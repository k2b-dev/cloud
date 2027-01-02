import { afterAll, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../../../../../../packages/ui/test/ssr-test-plugin";

// Gustav › Code on v2 (mockup cloud-dev/code-ueberall v4 `gustavList`, the empty state from code-projekte v21 `#empty`)
// in every state, from the fixtures of the person's Code list and the Code of places they manage.

const root = mkdtempSync(join(tmpdir(), "assistant-code-list-render-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

const fixtures = await import("../code-overview.fixture");
beforeAll(() => setSystemTime(new Date(fixtures.FIXTURE_NOW)));
afterAll(() => {
  setSystemTime();
  rmSync(root, { recursive: true, force: true });
});
const [{ default: CodeList }, { LocaleProvider }] = await Promise.all([import("./AssistantAppsV2.port"), import("@k2b/ui")]);

type Locale = "de" | "en";
const list = (state: import("../code-overview.fixture").AppsState, locale: Locale = "de", pauseReason?: string | null) => {
  const fixture = fixtures.myAppsFixture(state);
  if (fixture.initial && pauseReason !== undefined)
    fixture.initial = {
      ...fixture.initial,
      items: fixture.initial.items.map((item) => (item.state === "paused" ? { ...item, pauseReason } : item)),
    };
  return renderList(fixture, locale);
};
const renderList = (fixture: ReturnType<typeof fixtures.myAppsFixture>, locale: Locale) =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale,
      get children() {
        return createComponent(CodeList, {
          onCreateInChat: () => undefined,
          userId: "fixture",
          timeZone: fixtures.FIXTURE_TIME_ZONE,
          ...fixture,
        });
      },
    }),
  );
const visible = (html: string) =>
  html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();
const count = (html: string, needle: string) => html.split(needle).length - 1;

describe("Code list on v2", () => {
  test.each([
    ["manual", "Automationen pausiert", "Automations paused"],
    ["policy_changed", "Pausiert: Richtlinie", "Paused: policy"],
    ["revoked", "Freigabe widerrufen", "Approval revoked"],
    [null, "Pausiert", "Paused"],
  ] as const)("the overview names a %s pause by its reason in both languages", (reason, de, en) => {
    expect(visible(list("normal", "de", reason))).toContain(de);
    expect(visible(list("normal", "en", reason))).toContain(en);
  });
  test("one bar with the count and Gustav's create action, then one row per Code in the server's order", () => {
    const html = list("normal");
    const text = visible(html);
    // "Code" and the number of all Code in the list: the person's own and that of places they manage.
    expect(text).toContain("Code 7");
    // The AI action carries the same meaning on desktop and phone: plum with its sparkle, the verb alone.
    expect(html).toMatch(/data-variant="ai"[^>]*>[\s\S]*?ti-sparkles[\s\S]*?>Anlegen</);
    // The table's columns as the mockup names them, and the group "Dein Code" with its count.
    for (const head of ["Info", "Zustand", "Letzter Lauf", "Läufe, 30 Tage", "Seiten"]) expect(html).toContain(`>${head}</th>`);
    expect(text).toContain("Dein Code 4");
    const order = [">Wochenbericht Vertrieb<", ">Rückfragen sammeln<", ">Stoffpreise prüfen<", ">Angebote nachfassen<"].map((part) =>
      html.indexOf(part),
    );
    expect(order.every((position) => position >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // Each Code links to its project once: one table at every width, the phone keeps its first cell.
    expect(count(html, 'href="/app/assistant/code/c_')).toBe(4);
    // State in words: colour only where it needs the person, "Aktiv" with a dot alone when all is well.
    expect(html).toMatch(/class="cp-state" data-tone="bad"[^>]*>Fehler/);
    expect(html).toMatch(/class="cp-state" data-tone="warn"[^>]*>Pausiert/);
    expect(html).toMatch(/class="cp-state" data-tone="ok"[^>]*>Aktiv</);
    // One meaning per column: the schedule under the name, when it last ran, its pages (else "–").
    for (const part of ["Montags um 07:00", "Mo, 09.11."]) expect(text).toContain(part);
    expect(text).toContain("–");
  });

  test("English names the same parts", () => {
    const text = visible(list("normal", "en"));
    for (const part of ["Code 7", "Create", "Your Code 4", "Other Code you manage 3", "Runs, 30 days", "Failed", "Active"])
      expect(text).toContain(part);
  });

  test("Code of places the person manages follows as its own group: mark, place, state with why, runs of 30 days", () => {
    const html = list("normal");
    const text = visible(html);
    const managed = html.slice(html.indexOf("Weiterer Code, den du verwaltest"));
    expect(visible(managed)).toMatch(/^Weiterer Code, den du verwaltest 3/);
    // The own group's last row draws the line above the places' group (an attribute, not a page-wide :has()).
    expect(count(html, "data-end")).toBe(1);
    expect(html.lastIndexOf("data-end")).toBeLessThan(html.indexOf("Weiterer Code, den du verwaltest"));
    // Each place's row opens that place's Code page; a place without one shows its name without a link.
    for (const href of ["/app/grids/b_werk01/code", "/app/mail/mb_kont1/code"]) expect(managed).toContain(`href="${href}"`);
    expect(managed).toMatch(/<span class="cp-ttl"[^>]*>Code von Messe Frühjahr</);
    // The app's mark in its colour and the place's words under the name.
    expect(managed).toContain('data-k2-part="Mark"');
    expect(managed).toContain("#008f4c");
    for (const part of ["Grids · Base Werkstatt", "Mail · Postfach Kontakt", "Spaces · Messe Frühjahr"]) expect(text).toContain(part);
    // Waiting approval takes the state; Core's reason for the last failed run remains below it.
    expect(managed).toMatch(
      /data-tone="warn"[^>]*>Version 4 wartet auf Freigabe[\s\S]*?class="cp-l2 cp-why"[^>]*>Mail hat das Senden abgelehnt/,
    );
    expect(managed).toMatch(/data-tone="ok"[^>]*>Aktiv/);
    // Runs of 30 days: 30 bars, named in words for a screen reader, with the numbers below.
    expect(managed).toMatch(/class="cp-spark" role="img" aria-label="\d+ Läufe in 30 Tagen, 3 Fehler"/);
    expect(managed.match(/<i[^>]*height:\s*\d+px/g)?.length).toBe(90);
    // A managed Code has no pages of its own in this list.
    expect(visible(managed)).toContain("–");
  });

  test("without places the group stays away; a place that did not answer is said beside the group, with a way to read again", () => {
    const none = visible(list("ohne-orte"));
    expect(none).toContain("Code 4");
    expect(none).not.toContain("Weiterer Code");
    expect(list("ohne-orte")).not.toContain("data-end");
    const partial = visible(list("orte-fehlen"));
    for (const part of [
      "Weiterer Code, den du verwaltest 1",
      "Einige Orte haben nicht geantwortet, ihr Code fehlt hier.",
      "Erneut versuchen",
    ])
      expect(partial).toContain(part);
    expect(visible(list("orte-fehlen", "en"))).toContain("Some places did not answer, so their Code is missing here.");
    // When no place answered, the own Code stands as it is and the group says so.
    const fixture = fixtures.myAppsFixture("normal");
    const failed = visible(
      renderToString(() =>
        createComponent(LocaleProvider, {
          locale: "de",
          get children() {
            return createComponent(CodeList, {
              onCreateInChat: () => undefined,
              userId: "fixture",
              timeZone: fixtures.FIXTURE_TIME_ZONE,
              ...fixture,
              managed: null,
            });
          },
        }),
      ),
    );
    for (const part of ["Dein Code 4", "Code der Orte, die du verwaltest, konnte nicht geladen werden.", "Erneut versuchen"])
      expect(failed).toContain(part);
  });

  test.each([
    ["de", "Version 4 wartet auf Freigabe"],
    ["en", "Version 4 is awaiting approval"],
  ] as const)("managed Code carries its waiting version and page links in %s", (locale, waiting) => {
    const html = list("normal", locale);
    expect(visible(html)).toContain(waiting);
    expect(html).toMatch(/href="\/code\/c_werk01\/orders"[^>]*>Bestellungen</);
    expect(html).toMatch(/href="\/code\/c_werk01\/archive"[^>]*>Archiv</);
    expect(count(html, waiting)).toBe(2); // The shared state appears in the desktop column and the phone's state line.
    expect(html.replace(/<!--[\s\S]*?-->/g, "")).toMatch(
      new RegExp(`<td class="cp-hp"><span class="cp-state" data-tone="warn"[^>]*>${waiting}</span>`),
    );
    expect(visible(html)).toContain("Bestellungen , Archiv");
    expect(visible(html)).not.toContain("Version 0");
  });

  test.each([
    ["de", "+2 weitere Seiten"],
    ["en", "+2 more pages"],
  ] as const)("managed pages omit untitled URLs and name the remaining pages in %s", (locale, more) => {
    const fixture = structuredClone(fixtures.myAppsFixture("normal"));
    const row = fixture.managed!.items[0]!;
    row.pages = [
      { title: null, href: "/code/c_werk01/untitled" },
      { title: "Orders", href: "/code/c_werk01/orders" },
    ];
    row.pageCount = 3;
    const html = renderList(fixture, locale);
    expect(html).not.toContain("/code/c_werk01/untitled");
    expect(html).toMatch(/target="_blank" rel="noopener"[^>]*href="\/code\/c_werk01\/orders"[^>]*>Orders<i class="ti ti-external-link"/);
    expect(visible(html)).toContain(more);
    expect(html).toMatch(new RegExp(`href="/app/grids/b_werk01/code"[^>]*>${more.replace("+", "\\+")}<`));
    expect(html).toContain('class="cp-hp cp-pages"');
  });

  test("Core's newest failure names why only the run the row shows", () => {
    const fixture = fixtures.myAppsFixture("normal");
    const failing = fixture.initial!.items.find((item) => item.id === "c_stoff1")!;
    const shownRun = failing.extras!.runs![0]!.id;
    const render = (runId: string) =>
      visible(
        renderToString(() =>
          createComponent(LocaleProvider, {
            locale: "de",
            get children() {
              return createComponent(CodeList, {
                onCreateInChat: () => undefined,
                userId: "fixture",
                timeZone: fixtures.FIXTURE_TIME_ZONE,
                initial: { items: [{ ...failing, extras: { ...failing.extras!, failure: null } }], nextCursor: null },
                managed: { items: [], nextCursor: null, partial: false, stats: {} },
                stats: {
                  c_stoff1: {
                    days: null,
                    failures: { failed: 2, latest: { runId, at: "2026-11-14T05:30:00.000Z", reason: "Alter Grund eines anderen Laufs" } },
                  },
                },
              });
            },
          }),
        ),
      );
    expect(render(shownRun)).toContain("Alter Grund eines anderen Laufs");
    // A newer failure than Core's overview knows keeps its own reason or none, never another run's.
    expect(render("00000000-0000-4000-8000-0000000000ff")).not.toContain("Alter Grund eines anderen Laufs");
  });

  test("the phone's line under the name holds state and last run, the desk's the schedule", () => {
    const html = list("normal");
    expect(html).toMatch(/class="cp-l2 cp-desk"[^>]*>Montags um 07:00/);
    expect(html).toMatch(
      /class="cp-l2 cp-ph"[^>]*><span class="cp-state" data-tone="ok"[^>]*>Aktiv<\/span><span class="cp-muted"[^>]*> · /,
    );
    expect(count(html, 'class="cp-l2 cp-ph"')).toBe(7);
  });

  test("each row says when its Code runs, its state and the day it last ran, in German and English", () => {
    const de = visible(list("normal"));
    for (const part of [
      "Montags um 07:00",
      "Bei einem Ereignis",
      "Täglich um 06:30",
      "Freitags um 15:00",
      "Läuft gerade",
      "Fehler",
      "Pausiert",
      "Mo, 09.11.",
      "heute, 14:09",
      "Fr, 23.10.",
    ])
      expect(de).toContain(part);
    const en = visible(list("normal", "en"));
    for (const part of [
      "Mondays at 07:00",
      "On an event",
      "Daily at 06:30",
      "Fridays at 15:00",
      "Running",
      "Paused",
      "Mon, 11/09",
      "today, 14:09",
    ])
      expect(en).toContain(part);
  });

  test("the empty and the failed list say so in English too", () => {
    expect(visible(list("leer", "en"))).toContain("Tell Gustav what should happen for you regularly");
    expect(visible(list("leer", "en"))).toContain("“Summarise my open offers every Monday”");
    const failed = visible(list("fehler", "en"));
    expect(failed).toContain("Your automations could not be loaded.");
  });

  test("further pages: the count says there are more and the list's end stands in a Code's shape, without a button", () => {
    const html = list("schlimm");
    expect(visible(html)).toMatch(/Code \d+\+/);
    expect(visible(html)).not.toContain("Mehr laden");
    expect(html.match(/<tr class="cp-loading"/g)?.length).toBe(3);
  });

  test("the first project: two example sentences that start a chat, and Gustav's create action, once", () => {
    const html = list("leer");
    const text = visible(html);
    expect(text).toContain("Sag Gustav, was regelmäßig für dich passieren soll");
    expect(text).toContain("„Fasse mir jeden Montag meine offenen Angebote zusammen“");
    expect(text).toContain("„Leg Rechnungen aus meinen Mails im Ordner Buchhaltung ab“");
    expect(text.match(/\bAnlegen\b/g)?.length).toBe(1);
    expect(text).not.toContain("Gustav anlegen");
    expect(html).not.toContain('class="cp-t"');
  });

  test("loading names no number that is not true yet", () => {
    const html = list("laedt");
    expect(html).toContain('class="cp-t cp-clist"');
    expect(count(html, '<tr class="cp-loading"')).toBe(3);
    expect(count(html, 'role="status"')).toBe(1);
    expect(count(list("laedt", "en"), 'role="status"')).toBe(1);
    expect(html).not.toContain('class="cp-c"');
  });

  test("an error says that the automations did not load and offers to try again", () => {
    const text = visible(list("fehler"));
    expect(text).toMatch(/Deine Automationen konnten nicht geladen werden\.\s+Erneut versuchen/);
  });

  // Automationen als Code v5, a-apps: a Code that writes to its own chat names it; a missing chat needs the person.
  test("a Code's row names its chat after its schedule; a missing chat needs the person, in German and English", () => {
    const row = (html: string) => html.slice(html.indexOf(">Morgenbriefing<") - 600, html.indexOf(">Wochenbericht Vertrieb<"));
    const bound = list("chat");
    expect(visible(row(bound))).toContain("Mo–Fr um 07:00 · in „Morgenbriefing“");
    // "in" stays with the chat's name: a line never breaks between them.
    expect(row(bound)).toContain("in\u00a0„Morgenbriefing“");
    const missing = list("chat-fehlt");
    for (const part of ["Mo–Fr um 07:00 · Chat fehlt", "Braucht dich"]) expect(visible(row(missing))).toContain(part);
    expect(row(missing)).toMatch(/data-tone="bad"/);
    expect(missing).toContain('href="/app/assistant/code/c_brief1"');
    for (const part of ["· Chat missing", "Needs you"]) expect(visible(row(list("chat-fehlt", "en")))).toContain(part);
    expect(visible(row(list("chat", "en")))).toContain("· in “Morgenbriefing”");
  });

  test("a draft without a version says it has no schedule yet, beside its state", () => {
    const draft = {
      id: "c_brief1",
      title: "Morgenbriefing",
      state: "draft" as const,
      lastRun: null,
      automations: [],
      removedTargets: [],
      proposedTiming: [],
      extras: { runs: [], activity: null, failure: null },
    };
    const render = (locale: Locale) =>
      renderToString(() =>
        createComponent(LocaleProvider, {
          locale,
          get children() {
            return createComponent(CodeList, {
              onCreateInChat: () => undefined,
              userId: "fixture",
              timeZone: fixtures.FIXTURE_TIME_ZONE,
              initial: { items: [draft], nextCursor: null },
            });
          },
        }),
      );
    expect(visible(render("de"))).toContain("Noch ohne Zeitplan");
    expect(visible(render("de"))).toContain("Entwurf");
    expect(visible(render("en"))).toContain("No schedule yet");
  });

  // 3d: a status is a result word with its sign; never "Passt", "OK", "Gut" or "Fertig". Nothing technical shows either.
  test("no state shows a forbidden status word or an identifier", () => {
    const forbidden = /\b(Passt|OK|Okay|Gut|Fertig)\b/;
    const technical = /\bc_[a-z0-9]{4,}\b|[0-9a-f]{8}-[0-9a-f]{4}-|\bcron\b|\*\/\d|code\.ts|entrypoint/;
    for (const locale of ["de", "en"] as const)
      for (const state of ["normal", "leer", "laedt", "fehler", "lang", "chat", "chat-fehlt", "ohne-orte", "orte-fehlen"] as const) {
        const text = visible(list(state, locale));
        expect(text).not.toMatch(forbidden);
        expect(text).not.toMatch(technical);
      }
  });
});
