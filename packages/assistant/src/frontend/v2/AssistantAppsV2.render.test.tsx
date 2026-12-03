import { afterAll, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../../../ui/test/ssr-test-plugin";

// Gustav › Code on v2 (mockup cloud-dev/code-projekte v21, `#list` and `#empty`) in every state, from the fixtures of
// the person's Code list.

const root = mkdtempSync(join(tmpdir(), "assistant-code-list-render-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

const fixtures = await import("../code-overview.fixture");
beforeAll(() => setSystemTime(new Date(fixtures.FIXTURE_NOW)));
afterAll(() => {
  setSystemTime();
  rmSync(root, { recursive: true, force: true });
});
const [{ default: CodeList }, { LocaleProvider }] = await Promise.all([import("./AssistantAppsV2"), import("@k2b/ui")]);

type Locale = "de" | "en";
const list = (state: import("../code-overview.fixture").AppsState, locale: Locale = "de", pauseReason?: string | null) => {
  const fixture = fixtures.myAppsFixture(state);
  if (fixture.initial && pauseReason !== undefined)
    fixture.initial = {
      ...fixture.initial,
      items: fixture.initial.items.map((item) => (item.state === "paused" ? { ...item, pauseReason } : item)),
    };
  return renderToString(() =>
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
};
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
    expect(text).toContain("4 Code-Projekte");
    // Gustav's own deed is the list's primary; the page's ai scope makes it plum (the browser test reads its colour).
    expect(html).toMatch(/data-variant="primary"[^>]*>[\s\S]*?Mit Gustav anlegen/);
    // The table's columns as the mockup names them, and the group "Dein Code" with its count.
    for (const head of ["Projekt", "Zustand", "Letzter Lauf", "Seiten"]) expect(html).toContain(`>${head}</th>`);
    expect(text).toContain("Dein Code 4");
    const order = [">Wochenbericht Vertrieb<", ">Rückfragen sammeln<", ">Stoffpreise prüfen<", ">Angebote nachfassen<"].map((part) =>
      html.indexOf(part),
    );
    expect(order.every((position) => position >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // Each Code links to its project, in the table and in the phone's rows.
    expect(count(html, 'href="/app/assistant/code/c_')).toBe(8);
    // State in words: colour only where it needs the person, "An" with a dot alone when all is well.
    expect(html).toMatch(/class="cp-state" data-tone="bad"[^>]*>Letzter Lauf fehlgeschlagen/);
    expect(html).toMatch(/class="cp-state" data-tone="warn"[^>]*>Pausiert/);
    expect(html).toMatch(/class="cp-state" data-tone="ok"[^>]*>An</);
    // One meaning per column: the schedule under the name, when it last ran, its pages (else "–").
    for (const part of ["Montags um 07:00", "Mo, 09.11."]) expect(text).toContain(part);
    expect(text).toContain("–");
  });

  test("English names the same parts", () => {
    const text = visible(list("normal", "en"));
    for (const part of ["4 Code projects", "Create with Gustav", "Your Code 4", "Last run failed"]) expect(text).toContain(part);
  });

  test("each row says when its Code runs, its state and the day it last ran, in German and English", () => {
    const de = visible(list("normal"));
    for (const part of [
      "Montags um 07:00",
      "Bei einem Ereignis",
      "Täglich um 06:30",
      "Freitags um 15:00",
      "Läuft gerade",
      "Letzter Lauf fehlgeschlagen",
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
    expect(visible(list("leer", "en"))).toContain("No Code yet.");
    expect(visible(list("leer", "en"))).toContain("“Summarise my open offers every Monday”");
    const failed = visible(list("fehler", "en"));
    expect(failed).toContain("Your automations could not be loaded.");
    expect(failed).toContain("Loading does not change them.");
    expect(visible(list("laedt", "en"))).toContain("Loading Code …");
    // The loading line says so to assistive technology, as Waiting's loading rows do.
    expect(list("laedt")).toMatch(/<p[^>]*role="status"[^>]*>Code wird geladen …<\/p>/);
  });

  test("further pages: the count says there are more and a button loads them", () => {
    const text = visible(list("schlimm"));
    expect(text).toMatch(/\d+\+ Code-Projekte/);
    expect(text).toContain("Mehr laden");
  });

  test("the first project: two example sentences that start a chat, and Gustav's create action, once", () => {
    const html = list("leer");
    const text = visible(html);
    expect(text).toContain("Noch kein Code.");
    expect(text).toContain("„Fasse mir jeden Montag meine offenen Angebote zusammen“");
    expect(text).toContain("„Leg Rechnungen aus meinen Mails im Ordner Buchhaltung ab“");
    expect(text.split("Mit Gustav anlegen").length - 1).toBe(1);
    expect(html).not.toContain('class="cp-t"');
  });

  test("loading names no number that is not true yet", () => {
    const text = visible(list("laedt"));
    expect(text).toContain("Code wird geladen");
    expect(text).not.toContain("Code-Projekte");
  });

  test("an error says that the Code stays as it is and offers to try again", () => {
    const text = visible(list("fehler"));
    expect(text).toContain("Das Laden ändert nichts an ihnen.");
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
    expect(visible(render("de"))).toContain("Noch nicht eingeschaltet");
    expect(visible(render("en"))).toContain("No schedule yet");
  });

  // 3d: a status is a result word with its sign; never "Passt", "OK", "Gut" or "Fertig". Nothing technical shows either.
  test("no state shows a forbidden status word or an identifier", () => {
    const forbidden = /\b(Passt|OK|Okay|Gut|Fertig)\b/;
    const technical = /\bc_[a-z0-9]{4,}\b|[0-9a-f]{8}-[0-9a-f]{4}-|\bcron\b|\*\/\d|code\.ts|entrypoint/;
    for (const locale of ["de", "en"] as const)
      for (const state of ["normal", "leer", "laedt", "fehler", "lang", "chat", "chat-fehlt"] as const) {
        const text = visible(list(state, locale));
        expect(text).not.toMatch(forbidden);
        expect(text).not.toMatch(technical);
      }
  });
});
