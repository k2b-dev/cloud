import { describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { type Context, Hono } from "hono";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { z } from "zod";
import { describeRunFailure } from "../../../../../apps/cloud/services/core/src/code/read-model/run";
import { codeSurfaceFindings } from "../../../../../scripts/checks/code-no-source";
import { renderedText, withoutComments } from "../../../../../scripts/fixtures/rendered-markup";
import { withoutRunLogLifecycle } from "../../../../../scripts/fixtures/run-log-lifecycle";
import { registerSsrTestPlugin } from "../../../../ui/test/ssr-test-plugin";
import { currentLibrary } from "../../../test/future-capability-manifest";
import * as capabilityProvider from "../../capabilities/server";
import { capabilityResultSchema } from "../../contracts/capabilities";
import { cloudResourcePageHref } from "../../contracts/resource-pages";
import type { RequestAuthority } from "../../server/middleware/auth";
import * as coreLocation from "../../services/identity/core-origin";
import { buildProjectedUser } from "../../services/session/user";
import { loadCodeRunCallsForDetail, summarizeCallResult } from "./calls";
import { CODE_PAGE_FIXTURE_STATES, type CodePageFixtureState, codePageFixture } from "./code-page.fixture";
import { type CodePageData, type CodePageInvoke, VersionReadSchema } from "./data";
import { headActionFixture } from "./head-action.fixture";
import { codePageMessages } from "./messages";
import { nameRecentResults } from "./recent-names";
import { runLedgerFixture } from "./run-ledger.fixture";
import { describeCodeSchedule } from "./schedule";

const root = mkdtempSync(resolve(tmpdir(), "cloud-code-page-render-"));
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
registerSsrTestPlugin({ dev: true, rootDir: root });

const { default: CodePage } = await import("./CodePage");
const { default: CodeProject } = await import("./v2/CodeProject");
const { catalogCache, describeOperations, describeTarget, loadCodePage, permissionRef, visiblePersonIds } = await import("./load");
const capabilityServer = await import("../../capabilities/server");
const { loadCodeAttention } = await import("./attention");
const { codePageNeedsAttention } = await import("./CodePage");
const { linkedRoutes } = await import("./launch");
const { LocaleProvider } = await import("@k2b/ui");

const renderMarkup = (render: Parameters<typeof renderToString>[0]) => withoutComments(renderToString(render));

const html = (state: CodePageFixtureState, locale = "de") =>
  renderMarkup(() =>
    createComponent(LocaleProvider, {
      locale,
      get children() {
        return createComponent(CodePage, { data: codePageFixture(state, locale) });
      },
    }),
  );
/** Visible text only: server scripts and the reserved widths of status words stay out. */
const visibleText = (markup: string, separator = " ") =>
  renderedText(
    new HTMLRewriter()
      .on("script", { element: (element) => void element.remove() })
      .on('[aria-hidden="true"]', { element: (element) => void element.remove() })
      .transform(markup),
    separator,
  ).replaceAll(/\s+/g, " ");
const text = (state: CodePageFixtureState, locale = "de") => visibleText(html(state, locale));

describe("Code page: overview (Bild 19 to 21)", () => {
  test("the head says the state in one large word, the place and version in one quiet line, and offers Gustav and More", () => {
    const page = text("overview");
    expect(page).toContain("Automationen laufen · Version 4");
    expect(page).toContain("Postfach info@moebel-beispiel.de · Version 4 seit 28.10. von Ben Schulz");
    expect(page).toContain("Mit Gustav ändern");
    // "View code" and the account line with its handle are gone; the handle lives in the menu.
    expect(page).not.toContain("Code ansehen");
    expect(page).not.toContain("code-7k2q9m4xwt");
    expect(html("overview").match(/Kennung kopieren/g)).toHaveLength(1);
    expect(page).toContain("Quelltext lokal holen");
  });

  test("tabs in one row: overview, runs, secrets with a count, versions with a count, code only for editors", () => {
    const markup = html("overview");
    for (const tab of ["?tab=runs", "?tab=secrets", "?tab=versions", "?tab=code"]) expect(markup).toContain(`/app/mail/Mb4kd2/code${tab}`);
    const reader = html("reader");
    expect(reader).not.toContain("?tab=code");
    expect(reader).not.toContain("?tab=secrets");
  });

  test("the description is Gustav's one sentence with its plum mark; without one the line is gone", () => {
    expect(text("overview")).toContain("Trägt Lieferavise aus dem Postfach als Aufgaben im Space Logistik ein");
    expect(html("overview")).toContain('class="cloud-code__ai-mark" data-k2b-primary="ai"');
    expect(text("overview")).toContain("von Gustav beschrieben");
    const data = codePageFixture("overview");
    if (data.state.kind !== "ready") throw new Error("Expected ready fixture");
    data.state.words!.current = { ...data.state.words!.current!, description: { state: "missing", text: null, modelLabel: "" } };
    const page = renderedText(
      renderMarkup(() =>
        createComponent(LocaleProvider, {
          locale: "de",
          get children() {
            return createComponent(CodePage, { data });
          },
        }),
      ),
      " ",
    );
    expect(page).not.toContain("von Gustav beschrieben");
  });

  test("the situation: next run large, last run with its sign, and the last 30 runs as bars that each open their run", () => {
    const markup = html("overview");
    const page = text("overview");
    expect(page).toContain("Nächster Lauf");
    expect(page).toContain("in 11 Min.");
    expect(page).toContain("Zuletzt");
    expect(page).toContain("Letzte 30 Läufe · alle heute, davon 1 fehlgeschlagen");
    expect(page).toContain("Alle Läufe");
    expect(markup).toContain('data-variant="bar"');
    // Each of the 30 bars opens its run.
    expect(markup.match(/class="k2b-dot-strip__target" href="\/app\/mail\/Mb4kd2\/code\?tab=runs&amp;run=/g)).toHaveLength(30);
    expect(markup.match(/data-state="danger"/g)?.length).toBeGreaterThanOrEqual(1);
    for (const word of ["erfolgreich", "fehlgeschlagen", "übersprungen"]) expect(page).toContain(word);
  });

  test("what it did for you: two counted numbers and the latest effects, never for personal Code", () => {
    const page = text("overview");
    expect(page).toContain("Was die Automation erledigt hat diese Woche");
    expect(page).toContain("41 Aufgaben angelegt");
    expect(page).toContain("44 Unterhaltungen sortiert");
    // #80: only the name is the link; the rest of Core's sentence stays text (v12 picture 19).
    expect(html("overview")).toContain('Aufgabe <a href="/app/spaces/Lg8x2q">Lieferung Polsterei Weber</a> angelegt');
    expect(text("personal")).not.toContain("Was die Automation erledigt hat");
  });

  test("when it runs: schedule in words, what it does, last and next run, and run now", () => {
    const page = text("overview");
    expect(page).toContain("Wann sie läuft");
    expect(page).toContain("Alle 15 Minuten Trägt neue Lieferavise ein");
    expect(page).toContain("nächster Lauf in 11 Min.");
    expect(page).toContain("Montags um 07:00");
    expect(page).toContain("noch nie gelaufen");
    expect(page).toContain("Jetzt ausführen");
    expect(text("long")).toContain("4 weitere anzeigen");
  });

  test("what it may do: apps, the internet and its own data in one list, with the service account and no page", () => {
    const page = text("overview");
    expect(page).toContain("Was sie darf");
    expect(page).toContain("Aufgaben anlegen Spaces · Space Logistik");
    expect(page).toContain("bank.example und status.example aufrufen Internet · nur diese 2 URLs, nur verschlüsselt");
    expect(page).toContain(
      "Läuft als Dienstkonto „Code von info@moebel-beispiel.de“. Ob sie ein Ziel wirklich erreicht, entscheidet, wer das Ziel verwaltet.",
    );
    expect(page).toContain("Sie hat keine eigene Seite und nimmt nichts von außen an.");
    expect(page).not.toContain("Seiten und Routen");
    const pages = text("with-pages");
    expect(pages).toContain("Seiten und Routen");
    expect(pages).toContain("Rückruf bestätigen");
    expect(pages).toContain("öffentlich");
    expect(pages).toContain("api.buchhaltung-beispiel.de aufrufen Internet · bekommt das Secret „BUCHHALTUNG_TOKEN“");
    expect(pages).toContain("Internet · ohne Secret");
    expect(pages).toContain("Eigene Daten merken Liest und schreibt nur in der eigenen Datenbank · 12 MB");
    expect(pages).not.toContain("Sie hat keine eigene Seite");
  });

  test("a new version: the approval card above the situation, its new trigger marked, Gustav no longer filled", () => {
    const page = text("new-version");
    expect(page).toContain("Version 5 von info@moebel-beispiel.de einschalten?");
    expect(page).toContain("Bis dahin bleibt Version 4 eingeschaltet.");
    expect(page).toContain("Mo–Fr um 08:00");
    expect(page).not.toContain("5 weitere bleiben gleich.");
    expect(page).toContain("3 von 3 Beispielen erfolgreich");
    expect(page).toContain("Version 5 einschalten");
    expect(page).toContain("ab Version 5, noch aus");
    const markup = html("new-version");
    expect(markup.indexOf("cloud-code__approval")).toBeLessThan(markup.indexOf("cloud-code__lage"));
  });

  test("changes requested: the administrator's message and Gustav's rework", () => {
    const page = text("changes-requested");
    expect(page).toContain("Version 5 braucht noch Änderungen.");
    expect(page).not.toContain("Jana Probe hat sie geprüft und noch nicht freigegeben. Version 4 bleibt eingeschaltet.");
    expect(page).not.toContain("Nachricht von Jana Probe");
    expect(page).not.toContain("Bitte so ändern, dass nur PDF-Anhänge im Ordner landen.");
    expect(page).toContain("Gustav überarbeiten lassen");
    expect(page).not.toContain("Version 5 einschalten");
  });

  test("needs you: the large state turns red, the notice says what happened with two next steps", () => {
    const page = text("needs-you");
    expect(page).toContain("Eingeschaltet, Eingriff nötig");
    expect(page).toContain("Der Lauf ist fehlgeschlagen. Prüfe vor einer Wiederholung, was bis dahin passiert ist.");
    expect(page).toContain("Unterhaltungen lesen · 2 bestätigt · 1 Aufruf abgelehnt");
    expect(html("needs-you")).toContain('href="/app/spaces/Lg8x2q"');
    expect(page).toContain("Zugriff prüfen");
    expect(page).toContain("Lauf ansehen");
  });

  test("paused: brown state, resume in the head, no next run, every trigger paused, no host footer", () => {
    const page = text("paused");
    expect(page).toContain("Pausiert");
    expect(page).toContain("Version 4 · pausiert am 12.11.");
    expect(page).toContain("Automationen fortsetzen");
    expect(page).toContain("Nächster Lauf pausiert");
    expect(page).toContain("Letzte 30 Läufe vor der Pause");
    expect(page).not.toContain("Jetzt ausführen");
    const data = codePageFixture("paused");
    const footer = () => "Vorhandene E-Mails nachholen";
    const paused = renderedText(
      renderMarkup(() => createComponent(CodePage, { data, footer: footer() })),
      " ",
    );
    expect(paused).not.toContain("Vorhandene E-Mails nachholen");
    const active = renderedText(
      renderMarkup(() => createComponent(CodePage, { data: codePageFixture("overview"), footer: footer() })),
      " ",
    );
    expect(active).toContain("Vorhandene E-Mails nachholen");
  });

  test("pages and addresses copy only the URLs the server hands out: a member copies, a guest sees no route URL", () => {
    const render = (data: ReturnType<typeof codePageFixture>) =>
      renderMarkup(() =>
        createComponent(LocaleProvider, {
          locale: "de",
          get children() {
            return createComponent(CodePage, { data });
          },
        }),
      );
    const member = codePageFixture("with-pages");
    expect(visibleText(render(member))).toContain("URL kopieren");
    // As the loader serves a guest with a Code grant: Core projects no page links, the server no route URLs.
    const guest = codePageFixture("with-pages");
    if (guest.state.kind !== "ready") throw new Error("Expected ready fixture");
    guest.state = {
      ...guest.state,
      pages: { ...guest.state.pages!, homeUrl: null, pages: [] },
      automations: guest.state.automations!.map(({ pageLink: _, ...item }) => item),
      routeLinks: null,
    };
    const markup = render(guest);
    expect(visibleText(markup)).toContain("Rückruf bestätigen");
    expect(visibleText(markup)).not.toContain("URL kopieren");
    expect(markup).not.toContain("/code/c_3mfa");
  });

  test.each(["de", "en"])("%s: manually paused pages stay open and the pause names automations", (locale) => {
    const data = codePageFixture("with-pages", locale);
    if (data.state.kind !== "ready") throw new Error("Expected ready fixture");
    data.state.code = { ...data.state.code, state: "paused", pauseReason: "manual", pausedAt: "2026-11-12T10:02:00.000Z" };
    const page = renderMarkup(() =>
      createComponent(LocaleProvider, {
        locale,
        get children() {
          return createComponent(CodePage, { data });
        },
      }),
    );
    const words = renderedText(page, " ");
    expect(words).toContain(locale === "de" ? "Automationen pausiert" : "Automations paused");
    expect(words).toContain(locale === "de" ? "Automationen fortsetzen" : "Resume automations");
    expect(words).toContain(locale === "de" ? "Seiten und Routen bleiben erreichbar." : "Pages and routes remain reachable.");
    expect(words).toContain(locale === "de" ? "12. Nov. 2026" : "Nov 12, 2026");
    expect(page).toContain('href="/code/c_3mfa/rueckruf"');
    expect(words).not.toContain(
      locale === "de" ? "Nach dem Fortsetzen lassen sich die Seiten öffnen" : "Its pages can be opened once it resumes",
    );
    expect(words).not.toContain(locale === "de" ? "Jetzt ausführen" : "Run now");
    expect(words).not.toContain(locale === "de" ? "vor der Pause" : "before the pause");
  });

  test.each(["de", "en"])("%s: manual pause notice attributes the viewer, another person or an unnamed person", (locale) => {
    for (const who of ["viewer", "other", "hidden"] as const) {
      const data = codePageFixture("with-pages", locale);
      if (data.state.kind !== "ready") throw new Error("Expected ready fixture");
      Object.assign(data.state.code, {
        state: "paused",
        pauseReason: "manual",
        pausedAt: "2026-11-12T10:02:00.000Z",
        pausedBy: who === "hidden" ? null : { name: "Lea Muster", isYou: who === "viewer" },
      });
      const words = renderedText(
        renderMarkup(() =>
          createComponent(LocaleProvider, {
            locale,
            get children() {
              return createComponent(CodePage, { data });
            },
          }),
        ),
        " ",
      );
      const expected =
        locale === "de"
          ? who === "viewer"
            ? "über dieses Konto pausiert."
            : who === "other"
              ? "Lea Muster hat die Automationen am"
              : "Die Automationen sind seit"
          : who === "viewer"
            ? "You paused the automations on"
            : who === "other"
              ? "Lea Muster paused the automations on"
              : "Automations have been paused since";
      expect(words).toContain(expected);
      expect(words).toContain(locale === "de" ? "Seiten und Routen bleiben erreichbar." : "Pages and routes remain reachable.");
      if (who !== "viewer") expect(words).not.toContain(locale === "de" ? "über dieses Konto pausiert" : "You paused the automations");
      if (who === "hidden") expect(words).not.toContain("Lea Muster");
    }
  });
  test("empty, loading and error keep the page's frame and say so in one sentence", () => {
    expect(text("empty")).toContain("In eigenen Worten beschreiben, was passieren soll. Gustav schreibt und prüft die Automation.");
    expect(text("empty")).toContain("Mit Gustav erstellen");
    expect(html("loading")).toContain('aria-busy="true"');
    expect(html("loading")).toContain("cloud-code__skel-strip");
    expect(text("error")).toContain("Die Code-Seite konnte nicht geladen werden.");
    expect(text("error")).not.toContain("Das Laden ändert nichts");
    expect(text("error")).toContain("Erneut versuchen");
  });
});

describe("Code page: runs (Bild 22)", () => {
  test.each(["de", "en"])("%s: empty run output is a quiet sentence without an output box", (locale) => {
    const data = runLedgerFixture();
    if (data.state.kind !== "ready" || !data.state.run) throw new Error("Missing fixture");
    data.state.run.consoleOutput = { generation: 1, seq: 0, entries: [], droppedLines: 0, droppedBytes: 0 };
    for (const state of ["succeeded", "failed", "cancelled"] as const) {
      data.state.run.run.state = state;
      const markup = renderMarkup(() =>
        createComponent(LocaleProvider, {
          locale,
          get children() {
            return createComponent(CodePage, { data });
          },
        }),
      );
      expect(visibleText(markup)).toContain(locale === "de" ? "Kein Log" : "No log");
      expect(markup).not.toContain('class="k2b-run-log__output-toggle"');
      expect(markup).not.toContain('class="k2b-run-log__output"');
      expect(markup).toContain('class="cloud-code__quiet cloud-code__run-empty"');
      expect(visibleText(markup)).toContain("Lieferschein gelesen · 1 bestätigt");
    }
  });
  test.each([
    ["de", "running"],
    ["en", "running"],
    ["de", "queued"],
    ["en", "queued"],
  ] as const)("%s: active runs without output keep only their lifecycle head (%s)", (locale, state) => {
    const data = runLedgerFixture();
    if (data.state.kind !== "ready" || !data.state.run) throw new Error("Missing fixture");
    data.state.run.consoleOutput = { generation: 1, seq: 0, entries: [], droppedLines: 0, droppedBytes: 0 };
    data.state.run.run.state = state;
    const markup = renderMarkup(() =>
      createComponent(LocaleProvider, {
        locale,
        get children() {
          return createComponent(CodePage, { data });
        },
      }),
    );
    expect(visibleText(markup)).not.toContain(locale === "de" ? "Kein Log" : "No log");
    expect(markup).not.toContain("cloud-code__run-empty");
    expect(markup).not.toContain('class="k2b-run-log__output-toggle"');
    expect(markup).not.toContain('class="k2b-run-log__output"');
    expect(markup).toContain('class="k2b-run-log__main"');
    expect(visibleText(markup)).toContain("Lieferschein gelesen · 1 bestätigt");
  });
  test("v13 SSR combines state, planned steps and open output; readers keep only authorized summaries", () => {
    const data = runLedgerFixture();
    const markup = () =>
      renderMarkup(() =>
        createComponent(LocaleProvider, {
          locale: "de",
          get children() {
            return createComponent(CodePage, { data });
          },
        }),
      );
    const initialMarkup = markup();
    const initial = visibleText(initialMarkup);
    for (const text of ["Lieferschein #4711", "Beleg lesen", "Positionen übernehmen", "Beleg ablegen", "14 Positionen erkannt", "Ausgabe"])
      expect(initial).toContain(text);
    expect(initialMarkup).toMatch(/class="k2b-run-log__output-toggle"[^>]*aria-expanded="true"/);
    expect(initial).not.toContain("Was passiert ist");
    expect(initial).not.toContain("Verbindung wird hergestellt");
    expect(initial).toContain("13:48:42");
    if (data.state.kind !== "ready") throw new Error("Missing fixture");
    data.state.permission = "reader";
    const readerMarkup = markup();
    const reader = visibleText(readerMarkup);
    expect(reader).not.toContain("14 Positionen erkannt");
    expect(reader).not.toContain("Beleg lesen");
    expect(reader).toContain("Lieferschein gelesen · 1 bestätigt");
    expect(readerMarkup).not.toContain("k2b-run-log__output-toggle");
    const summaryMarkup = readerMarkup.match(/<div class="cloud-code__run-summary">[\s\S]*?<\/div>/)?.[0];
    expect(summaryMarkup).toBeDefined();
    expect(summaryMarkup).not.toMatch(/<time|\d{2}:\d{2}/);
    expect(readerMarkup).toContain('class="cloud-code__quiet cloud-code__run-access"');
    expect(readerMarkup.match(/class="k2b-run-log__meta"[\s\S]*?<\/span>/)?.[0] ?? "").not.toContain("Nur wer");
  });
  test("expiry names its cause and an omitted run never pretends it has not run yet", () => {
    const data = runLedgerFixture();
    if (data.state.kind !== "ready" || !data.state.run) throw new Error("Missing fixture");
    const detail = data.state.run;
    const markup = () =>
      renderMarkup(() =>
        createComponent(LocaleProvider, {
          locale: "de",
          get children() {
            return createComponent(CodePage, { data });
          },
        }),
      );
    Object.assign(detail.run, { state: "failed", outcome: "wall_clock_limit", endedAt: data.dates.now });
    const failed = visibleText(markup());
    expect(failed).toContain("Zeitlimit erreicht");
    expect(failed).not.toContain("wall_clock_limit");
    Object.assign(detail.run, { state: "skipped", outcome: "previous_schedule_running" });
    const skipped = visibleText(markup());
    expect(skipped).toContain("Lauf übersprungen");
    expect(skipped).not.toContain("Noch nicht ausgeführt");
  });
  test("an aborted run with no steps or logs keeps its confirmed calls", () => {
    const data = codePageFixture("run-failed");
    if (data.state.kind !== "ready" || !data.state.run) throw new Error("Missing fixture");
    data.state.run.consoleOutput = { generation: 1, seq: 0, entries: [], droppedLines: 0, droppedBytes: 0 };
    data.state.run.run.outcome = "lease_lost";
    // The list and selected snapshot describe the same aborted run.
    const abortedId = data.state.run.run.id;
    const listed = data.state.runs?.items.find((run) => run.id === abortedId);
    if (listed) listed.outcome = "lease_lost";
    data.state.words!.runs[data.state.run.run.id]!.reason = describeRunFailure("lease_lost", "de");
    const page = visibleText(
      renderMarkup(() =>
        createComponent(LocaleProvider, {
          locale: "de",
          get children() {
            return createComponent(CodePage, { data });
          },
        }),
      ),
    );
    expect(page).toContain("Unterhaltungen lesen · 2 bestätigt");
    expect(page).toContain("1 Aufruf abgelehnt");
    expect(page).toContain("Runner-Verbindung verloren. Prüfe die gespeicherten Aufrufe");
  });
  test("failed readers keep the cause before the output restriction; loss does not hide it", () => {
    const data = runLedgerFixture(true);
    if (data.state.kind !== "ready" || !data.state.run) throw new Error("Missing fixture");
    data.state.run.run.outcome = "wall_clock_limit";
    data.state.words!.runs[data.state.run.run.id]!.reason = describeRunFailure("wall_clock_limit", "de");
    data.state.run.consoleOutput!.droppedLines = 2;
    const render = () =>
      visibleText(
        renderMarkup(() =>
          createComponent(LocaleProvider, {
            locale: "de",
            get children() {
              return createComponent(CodePage, { data });
            },
          }),
        ),
      );
    expect(render()).toContain("Zeitlimit erreicht · 2 Log-Einträge konnten nicht aufbewahrt werden.");
    data.state.permission = "reader";
    const reader = render();
    const causeAt = reader.indexOf("Zeitlimit erreicht");
    expect(causeAt).toBeGreaterThan(-1);
    expect(reader.indexOf("Nur wer diesen Code verwaltet, sieht sein Log.")).toBeGreaterThan(causeAt);
    expect(reader).not.toContain("14 Positionen erkannt");
  });
  test.each([
    ["wall_clock_limit", "Zeitlimit erreicht"],
    ["memory_limit", "Das Skript brauchte mehr Speicher, als ein Lauf hat (standardmäßig 128 MiB)."],
    ["stalled", "Runner antwortet nicht mehr"],
    ["lease_lost", "Runner-Verbindung verloren. Prüfe die gespeicherten Aufrufe"],
    ["failed", null],
  ] as const)("stored outcome %s reaches the RunLog head through Core's read-model reason", (outcome, expected) => {
    const data = runLedgerFixture(true);
    if (data.state.kind !== "ready" || !data.state.run) throw new Error("Missing fixture");
    data.state.run.run.outcome = outcome;
    // Keep the actual Core projection populated: clearing it would only test the host's live fallback.
    data.state.words!.runs[data.state.run.run.id]!.reason = describeRunFailure(data.state.run.run.outcome, "de");
    const markup = renderMarkup(() =>
      createComponent(LocaleProvider, {
        locale: "de",
        get children() {
          return createComponent(CodePage, { data });
        },
      }),
    );
    const head = markup.match(/<header class="k2b-run-log__head"[\s\S]*?<\/header>/)?.[0];
    expect(head).toBeDefined();
    expect(visibleText(head!)).toContain("Gescheitert nach 0:22");
    if (expected) expect(visibleText(head!)).toContain(expected);
    else expect(visibleText(head!)).not.toContain("Fehlgeschlagen");
    expect(visibleText(head!)).not.toContain(outcome);
  });
  test("filters with counts, runs in words without numbers or code names, the selected run on the right", () => {
    const page = text("runs");
    expect(page).toContain("Alle 30");
    expect(page).toContain("Fehlgeschlagen 1");
    expect(page).toContain("Übersprungen 2");
    expect(page).toContain("Aufgaben anlegen · 3 bestätigt");
    expect(page).toContain("vor 4 Min. · nach Zeitplan");
    expect(page).toContain("Der vorige Lauf lief noch");
    expect(page).not.toContain("lieferungenEintragen");
    expect(page).not.toMatch(/#[0-9a-f]{6}/);
    expect(page).toContain("nach Zeitplan „Alle 15 Minuten“ · Version 4");
    expect(page).toMatch(/\bLog\b/);
    expect(page).not.toContain("Was passiert ist");
    expect(html("runs")).toContain('class="k2b-run-log');
    expect(html("runs")).toContain('data-phone="detail"');
    expect(html("runs-list")).toContain('data-phone="list"');
  });

  test("a failed run: RunLog with its reason, check access, repeat and the sentence about repeating", () => {
    const page = text("run-failed");
    expect(page).toContain("Fehlgeschlagen");
    expect(page).toContain("Gescheitert nach");
    expect(page).toContain("Zugriff prüfen");
    expect(page).toContain("Lauf wiederholen …");
    expect(page).toContain("„Lauf wiederholen …“ startet einen neuen Lauf mit der Version, die dann eingeschaltet ist.");
  });

  test("empty, error and long", () => {
    expect(text("runs-empty")).not.toContain("Noch kein Lauf.");
    expect(text("runs-empty")).toContain("Der erste Lauf startet in 11 Min.");
    expect(text("runs-error")).toContain("Die Läufe konnten nicht geladen werden.");
    expect(text("runs-error")).toContain("Erneut versuchen");
    const long = text("runs-long");
    expect(long).toContain("Ältere Läufe laden");
    // Not every run is loaded, so the chips name their filter without a number.
    expect(long).not.toContain("Alle 30");
  });

  test("readers see that a run failed, never its calls", () => {
    const page = text("reader");
    expect(page).not.toContain("Lauf wiederholen");
    expect(page).not.toContain("Zugriff prüfen");
  });
});

describe("Code page: versions (Bilder 23, 24)", () => {
  test("the list: each version, who and when, its state in one word, and the hint to cld code pull", () => {
    const page = text("versions");
    for (const words of [
      "Version 5",
      "Bereit, noch aus",
      "Version 4",
      "Eingeschaltet",
      "Ersetzt",
      "Abgelehnt",
      "Version 5 · Bereit, noch aus Lea Muster · heute, 13:41",
    ])
      expect(page).toContain(words);
    expect(page).toContain("Den Code der eingeschalteten Version zeigt der Tab „Code“, nur zum Lesen.");
    const markup = html("versions");
    expect(markup).toContain("<code>cld code pull</code>");
    expect(markup.match(/data-k2-part="Digest.Entry"/g)).toHaveLength(5);
    expect(markup).toMatch(/<time datetime="[^"]+">heute, 13:41<\/time>/);
  });

  test("a new version in words: approval card, Gustav's text marked, and examples with their result word; no code diff", () => {
    const page = text("versions");
    expect(page).toContain("Version 5 von info@moebel-beispiel.de einschalten?");
    expect(page).toContain("Was Gustav geändert hat");
    expect(page).toContain("von Gustav beschrieben, nicht von Cloud geprüft");
    expect(page).toContain("Beispiele 3 von 3 Beispielen erfolgreich");
    expect(page).toContain("Lieferavis ohne Anhang");
    expect(page).not.toContain("code.ts");
    expect(html("versions")).not.toContain("k2b-code-diff");
  });

  test("the running version, behaviour only, changes requested, rejected, first, error and long", () => {
    expect(text("versions-active")).toContain("Was sich an Zugriffen und Auslösern geändert hat");
    expect(text("versions-behavior")).toContain("Alles ansehen");
    expect(text("versions-changes")).toContain("Alles ansehen");
    expect(text("versions-rejected")).toContain("Version 2 wurde abgelehnt.");
    expect(text("versions-rejected")).toContain("Alles ansehen");
    expect(text("versions-first")).toContain("Die erste Version. Es gibt nichts zu vergleichen.");
    expect(text("versions-list")).toContain("Eine Version auswählen, um ihre Änderungen zu sehen.");
    expect(text("versions-error")).toContain("Diese Version konnte nicht geladen werden.");
    const history = html("versions-long");
    expect(history).toContain('class="k2-virtual-end"');
    expect(history).not.toContain("Ältere Versionen laden");
  });
});

describe("Code page: secrets (Bild 26)", () => {
  test("each secret with where it goes, whether a value is stored and what to do", () => {
    const page = text("secrets");
    expect(page).toContain("Ein Secret ist ein Passwort oder Schlüssel für einen fremden Dienst.");
    expect(page).toContain("Geht nur an api.buchhaltung-beispiel.de");
    expect(page).toContain("Hinterlegt");
    expect(page).toContain("geändert am 30.10. von Jana Probe");
    expect(page).toContain("Wert ersetzen");
    expect(page).toContain("Löschen");
    expect(page).toContain("Secret anlegen");
    const missing = text("secrets-missing");
    expect(missing).toContain("Kein Wert");
    expect(missing).toContain("Läufe, die ihn brauchen, schlagen fehl");
    expect(missing).toContain("Wert eintragen");
  });

  test("refused, unclear, empty, error and long; unclear never offers to try again", () => {
    expect(text("secrets-refused")).toContain("Cloud hat den neuen Wert abgelehnt. Für BUCHHALTUNG_TOKEN gilt weiter der bisherige Wert.");
    expect(text("secrets-refused")).toContain("Wert noch einmal eintragen");
    const unclear = text("secrets-unknown");
    expect(unclear).toContain("Cloud weiß noch nicht, ob der neue Wert gespeichert ist.");
    expect(unclear).toContain("Stand prüfen");
    expect(unclear).not.toContain("Erneut versuchen");
    expect(text("secrets-empty")).toContain("Diese Automation braucht kein Secret.");
    expect(text("secrets-error")).toContain("Erneut versuchen");
    expect(text("secrets-long")).toContain("6 weitere anzeigen");
  });
});

describe("Code page: personal Code (CODE_P)", () => {
  test("its own name with the state, your Code, no counted effects, and runs as you", () => {
    const page = text("personal");
    expect(page).toContain("Wochenbericht Vertrieb Automationen laufen · Version 2");
    expect(page).toContain("Eigener Code · Version 2");
    expect(page).toContain("Läuft mit den Rechten des eigenen Kontos und keinen weiteren.");
    expect(page).not.toContain("Dienstkonto");
    expect(text("personal-needs-you")).toContain("Eingeschaltet, Eingriff nötig");
    expect(text("personal-error")).toContain("Diese Automation konnte nicht geladen werden.");
    expect(html("personal-loading")).toContain('aria-busy="true"');
  });
});

for (const locale of ["de", "en"]) {
  // The code tab is the one place for source (3p), also with another version chosen; its field carries its own exemption.
  describe(`${locale}: no state shows source, identifiers or an unqualified status word`, () => {
    test.each(CODE_PAGE_FIXTURE_STATES.filter((name) => name !== "code" && name !== "code-version"))("%s", (state) => {
      const visible = renderedText(
        withoutRunLogLifecycle(
          new HTMLRewriter().on("script", { element: (element) => void element.remove() }).transform(html(state, locale)),
        ),
        "\n",
      );
      expect(codeSurfaceFindings(`${locale}/${state}`, visible)).toEqual([]);
      // v13 names the run state in RunLog's head ("Fertig nach …" / "Done in …").
      // Other surfaces must continue to name the concrete result.
      for (const word of ["Passt", "Fertig", "Done", "OK"]) expect(visible.split(/\s+/)).not.toContain(word);
    });
  });
}

test("only fixed lifecycle words are exempt; RunLog metadata and output stay checked", () => {
  const markup =
    '<section class="k2b-run-log"><header class="k2b-run-log__head"><span class="k2b-run-log__main">Fertig nach 0:12</span><span class="k2b-sr-only" role="status">Fertig</span><span class="k2b-run-log__meta">Done</span></header><p>source.ts</p></section>';
  const remaining = renderedText(withoutRunLogLifecycle(markup));
  expect(remaining).toContain("Done");
  expect(remaining).toContain("source.ts");
  expect(remaining).not.toContain("Fertig");
  expect(() => withoutRunLogLifecycle(markup.replace("Fertig nach 0:12", "source.ts"))).toThrow("Unexpected RunLog lifecycle text");
});

test("English copy", () => {
  const page = text("overview", "en");
  expect(page).toContain("Automations running · Version 4");
  expect(page).toContain("What it may do");
  expect(page).toContain("When it runs");
  expect(text("needs-you", "en")).toContain("Switched on, needs you");
});

describe("Code page helpers", () => {
  test("SSR supplies localized running and done words for allowed operations before a live call arrives", async () => {
    const catalog = async () => ({
      ok: true as const,
      data: {
        appId: "library",
        appName: "Library",
        appIcon: "ti ti-books",
        appDescription: "Books",
        manifest: currentLibrary.manifest,
      },
    });
    const entry = currentLibrary.manifest.queries[0]!;
    const operation = `library.${entry.localId}`;
    const labels = await describeOperations([operation, operation, "library.missing"], catalog, "de");
    expect(Object.keys(labels)).toEqual([operation]);
    expect(labels[operation]).toMatchObject({
      title: entry.title,
      app: "Library",
      running: `${entry.title} …`,
      done: `${entry.title} · erledigt`,
    });
    expect((await describeOperations([operation], catalog, "en"))[operation]?.done).toBe(`${entry.title} · done`);
  });
  test("a target is described from its type in the registry: type title, icon and a link only for a pattern with just :id", async () => {
    const library = {
      appId: "library",
      appName: "Library",
      appIcon: "ti ti-books",
      appDescription: "Books",
      manifest: {
        ...currentLibrary.manifest,
        resourcePages: [
          { type: "book", path: "/app/library/books/:id" },
          { type: "author", path: "/app/library/:shelf/authors?author=:id" },
        ],
      },
    };
    const catalog = async () => ({ ok: true as const, data: library });
    expect(await describeTarget({ type: "library.book", id: "b 1" }, { codeId: "c1" }, catalog)).toEqual({
      key: "library.book\u0000b 1",
      ref: { type: "library.book", id: "b 1" },
      title: null,
      typeTitle: "Book",
      icon: null,
      own: false,
      href: "/app/library/books/b%201",
    });
    // An author's page also needs its shelf: the reference alone cannot fill it, so only the ID shows.
    expect(await describeTarget({ type: "library.author", id: "a1" }, { codeId: "c1" }, catalog)).toMatchObject({ href: null });
    // A type without pages, an unknown app and a broken registry leave the ID only.
    expect(await describeTarget({ type: "library.shelf", id: "s1" }, { codeId: "c1" }, catalog)).toMatchObject({
      href: null,
      typeTitle: "Shelf",
    });
    expect(await describeTarget({ type: "library.book", id: "b1" }, { codeId: "c1" }, async () => null)).toMatchObject({
      title: null,
      typeTitle: null,
      href: null,
    });
    expect(cloudResourcePageHref("/app/spaces/:id", "k7qm2x9a")).toBe("/app/spaces/k7qm2x9a");
    expect(cloudResourcePageHref("/app/spaces/:space?item=:id", "it_1")).toBeNull();
    expect(cloudResourcePageHref("/app/files?file=:id", "a/b")).toBe("/app/files?file=a%2Fb");
  });

  test("the page's own attention follows Core's rule: failed run or pending approval", () => {
    expect(codePageNeedsAttention(codePageFixture("overview").state)).toBe(false);
    expect(codePageNeedsAttention(codePageFixture("refused").state)).toBe(true);
    expect(codePageNeedsAttention(codePageFixture("approval").state)).toBe(true);
    expect(codePageNeedsAttention(codePageFixture("paused").state)).toBe(false);
  });

  test("Core down, failing or slow: no dot and no error, within the timeout", async () => {
    const c = { req: { raw: { signal: new AbortController().signal }, header: () => undefined } } as unknown as Context;
    const ref = { type: "mail.mailbox", id: "Mb4kd2" };
    const down = (async () => {
      throw new Error("connect ECONNREFUSED");
    }) as CodePageInvoke;
    expect(await loadCodeAttention(c, ref, { invoke: down })).toBeNull();
    const refused = (async () => ({ ok: false, error: { code: "APP_UNAVAILABLE", message: "down", status: 503 } })) as CodePageInvoke;
    expect(await loadCodeAttention(c, ref, { invoke: refused })).toBeNull();
    const hanging = (() => new Promise(() => {})) as CodePageInvoke;
    const started = performance.now();
    expect(await loadCodeAttention(c, ref, { invoke: hanging, timeoutMs: 50 })).toBeNull();
    expect(performance.now() - started).toBeLessThan(1_000);
    const answer =
      (items: Array<{ codeId: string; reasons: string[] }>): CodePageInvoke =>
      async (_invocation, schema) => ({ ok: true, data: capabilityResultSchema(schema).parse({ data: { items } }) });
    expect(await loadCodeAttention(c, ref, { invoke: answer([]) })).toEqual({ visible: false, attention: false });
    expect(await loadCodeAttention(c, ref, { invoke: answer([{ codeId: "c_3mfa", reasons: [] }]) })).toEqual({
      visible: true,
      attention: false,
    });
    expect(await loadCodeAttention(c, ref, { invoke: answer([{ codeId: "c_3mfa", reasons: ["access_missing"] }]) })).toEqual({
      visible: true,
      attention: true,
    });
  });

  test("a permission without a target is an app-wide grant, as Core plans it", () => {
    expect(permissionRef({ operation: "spaces.space.list", target: null })).toEqual({ type: "app", id: "spaces" });
    expect(permissionRef({ operation: "spaces.task.create", target: { type: "spaces.space", id: "sp_2lg8" } })).toEqual({
      type: "spaces.space",
      id: "sp_2lg8",
    });
    expect(permissionRef({ operation: "spaces.task.create", target: { type: "spaces.space", id: null } })).toBeNull();
  });

  test("guests see only their own name, like in directory search", () => {
    const me = "00000000-0000-4000-8000-0000000000a1";
    const other = "00000000-0000-4000-8000-0000000000b1";
    expect(visiblePersonIds([me, other, null, "not-a-uuid"], { id: me, directory: true })).toEqual([me, other]);
    expect(visiblePersonIds([me, other], { id: me, directory: false })).toEqual([me]);
  });

  test("a failed run's detail reads further calls until its first action", async () => {
    const calls = [...Array.from({ length: 23 }, () => "query" as const), "action" as const, "query" as const];
    const reads: number[] = [];
    const invoke: CodePageInvoke = async (invocation, schema) => {
      const { cursor, limit } = z.object({ cursor: z.number(), limit: z.number() }).parse(invocation.input);
      reads.push(cursor);
      // A large first result leaves room for just five calls in Core's first reply.
      const batch = calls.slice(cursor, cursor + (cursor ? limit : 5));
      return {
        ok: true,
        data: capabilityResultSchema(schema).parse({
          data: {
            run: {
              id: "00000000-0000-4000-8000-000000000099",
              versionId: "00000000-0000-4000-8000-000000000004",
              trigger: "schedule",
              entrypoint: "lieferungenEintragen",
              state: "failed",
              outcome: "failed",
              createdAt: "2026-11-01T08:30:00.000Z",
              startedAt: null,
              endedAt: null,
            },
            contents: {
              input: null,
              inputChunked: false,
              content: null,
              calls: batch.map((kind, index) => ({
                ordinal: cursor + index + 1,
                kind,
                capability: "mail.conversation.list",
                call: null,
                result: null,
                state: "succeeded",
                startedAt: "2026-11-01T08:30:01.000Z",
              })),
              nextCursor: cursor + batch.length < calls.length ? cursor + batch.length : null,
            },
          },
        }),
      };
    };
    const result = await loadCodeRunCallsForDetail(invoke, "c_3mfa", "00000000-0000-4000-8000-000000000099");
    expect(result?.calls.some((call) => call.kind === "action")).toBe(true);
    expect(reads).toEqual([0, 5, 20]);
    expect(result?.calls.map((call) => call.ordinal)).toEqual(calls.map((_, index) => index + 1));
  });

  test("schedules read as short sentences and fall back to the expression", () => {
    expect(describeCodeSchedule("0 8 * * 1-5", "de")).toBe("Mo–Fr 08:00");
    expect(describeCodeSchedule("30 6 * * *", "en")).toBe("daily 06:30");
    expect(describeCodeSchedule("0 7 1 * *", "de")).toBe("am 1. jedes Monats 07:00");
    expect(describeCodeSchedule("5 * * * *", "de")).toBe("stündlich zur Minute 5");
    expect(describeCodeSchedule("0 7 * 1 *", "de")).toBe("0 7 * 1 *");
  });

  test("call results become one short line, preferring an error message", () => {
    const reserved = { ok: false, error: { code: "code_ai_budget_reserved" } };
    expect(summarizeCallResult(reserved, "en")).toContain("Wait for that call");
    expect(summarizeCallResult(reserved, "de-CH")).toContain("Erst nach seinem Abschluss einen neuen Aufruf starten");
    const budget = { ok: false, error: { code: "code_ai_budget_limit" } };
    expect(summarizeCallResult(budget, "en")).toContain("No AI call was started");
    expect(summarizeCallResult(budget, "de-CH")).toContain("Es wurde kein KI-Aufruf gestartet");
    for (const code of ["code_ai_daily_budget_limit", "code_ai_owner_daily_budget_limit"]) {
      expect(summarizeCallResult({ ok: false, error: { code } }, "en")).toContain("next installation calendar day");
      expect(summarizeCallResult({ ok: false, error: { code } }, "de-CH")).toContain("Kalendertag der Installation");
    }
    const people = { ok: false, error: { code: "only_for_people", status: 400 } };
    expect(summarizeCallResult(people, "en")).toBe("Only for people");
    expect(summarizeCallResult(people, "de-CH")).toBe("Nur für Personen");
    expect(summarizeCallResult({ error: { code: "FORBIDDEN", message: "Zugriff entfernt" } })).toBe("Zugriff entfernt");
    expect(summarizeCallResult({ id: "t_1" })).toBe('{"id":"t_1"}');
    expect(summarizeCallResult("x".repeat(400))?.length).toBe(160);
    expect(summarizeCallResult(null)).toBeNull();
  });
});

describe("Code page loader", () => {
  const V4 = "00000000-0000-4000-8000-000000000004";
  const RUN = "2284a1b2-0000-4000-8000-000000000004";
  const space = { type: "spaces.space", id: "k7qm2x9a" };
  const manifest = {
    entrypoints: [{ kind: "schedule", entrypoint: "lieferungenEintragen", cron: "0 8 * * 1-5" }],
    permissions: [
      { operation: "spaces.task.create", target: space, file: "code.ts", line: 3 },
      { operation: "spaces.task.update", target: { type: "spaces.task", id: "it_7f3k" }, file: "code.ts", line: 4 },
    ],
  };
  const failedRun = {
    id: RUN,
    versionId: V4,
    trigger: "schedule",
    entrypoint: "lieferungenEintragen",
    state: "failed",
    outcome: "failed",
    firstRefusedCallOrdinal: 2 as number | null,
    createdAt: "2026-11-01T08:30:00.000Z",
    startedAt: null,
    endedAt: null,
  };
  /** A version in words, as Core's read model answers: only the fields the schema requires. */
  const versionWords = (versionId: string) => ({
    versionId,
    number: 4,
    submittedAt: "2026-10-28T09:00:00.000Z",
    locale: "de",
    description: { state: "visible", text: "Legt werktags Aufgaben im Space Logistik an.", modelLabel: "" },
    assurance: "Cloud begrenzt die Zugriffe auf die Apps und Ziele dieser Version.",
    mayDo: { items: [{ text: "Aufgabe erstellen · Space Logistik", app: "Spaces" }], more: 0, moreText: null },
    timing: { items: [{ text: "Mo–Fr 08:00" }], more: 0, moreText: null },
    changes: {
      state: "first",
      text: "Erste Version",
      rows: { items: [{ kind: "same", text: "Aufgabe erstellen · Space Logistik" }], more: 0, moreText: null },
      assurance: "Cloud prüft Zugriffe und Auslöser, nicht das Verhalten.",
    },
    examples: { state: "none", passed: 0, total: 0, summary: "Keine Beispiele", explanation: "", items: [] },
    notices: { items: [], more: 0, moreText: null },
  });
  /** The Code's account as Core's owner lookup answers it, for "Give access" on the rights tab. */
  const codeAccount = {
    principal: { type: "service_account" as const, serviceAccountId: "30000000-0000-4000-8000-000000000001" },
    status: "active" as const,
    display: {
      displayName: "Code von info@",
      serviceAccountOwner: "code" as const,
      serviceAccountDescription: "Dienstkonto eines Postfachs",
    },
  };
  /** Core as the page reads it; every other app answers with an error, so any call to one would show. */
  /** A policy refusal before the target refusal. */
  const policyCall = {
    ordinal: 1,
    kind: "action",
    capability: "spaces.comment.create",
    refusalKind: "policy",
    call: null,
    result: { ok: false, error: { code: "code_policy_never" } },
    state: "failed",
    startedAt: "2026-11-01T08:30:01.000Z",
  };
  const core =
    (permission: "editor" | "reader", run: typeof failedRun, firstCall = policyCall, checkedManifest: unknown = manifest) =>
    (capabilityId: string, input: { content?: unknown; cursor?: number; versionId?: string }) => {
      if (capabilityId === "code.version.words") return versionWords(input.versionId ?? V4);
      if (capabilityId === "code.list")
        return {
          items: [{ id: "c_3mfa", title: "Code", state: "active", activeVersionId: V4, pauseReason: null, permission }],
          nextCursor: null,
        };
      if (capabilityId === "code.version.list")
        return {
          items: [
            { version: { id: V4, number: 4, createdBy: null, createdAt: "2026-10-28T09:00:00.000Z" }, status: "approved", decision: null },
          ],
          nextBefore: null,
        };
      if (capabilityId === "code.version.read")
        return {
          version: { id: V4, number: 4, createdBy: null, createdAt: "2026-10-28T09:00:00.000Z" },
          content: input.content ? { text: JSON.stringify(checkedManifest), nextOffset: null } : null,
        };
      if (capabilityId === "code.run.list") return { items: [run], nextCursor: null };
      if (capabilityId === "code.run.failures")
        return { failed: 3, latestFailure: { runId: run.id, at: run.createdAt, outcome: null, reason: null } };
      if (capabilityId === "code.run.routes") return { items: [{ entrypoint: "home", calls: 12, failed: 1 }], truncated: false };
      if (capabilityId === "code.owner.account") return { account: codeAccount };
      if (capabilityId === "code.secret.list") return { items: [], nextCursor: null };
      if (capabilityId === "code.run.read")
        return {
          run,
          contents:
            permission === "editor"
              ? {
                  input: null,
                  inputChunked: false,
                  content: null,
                  calls: (input.cursor ?? 0) === 0 ? [firstCall] : [],
                  nextCursor: null,
                  firstRefusedCall: run.firstRefusedCallOrdinal
                    ? { ordinal: 2, kind: "action", capability: "spaces.task.create", target: space }
                    : null,
                }
              : null,
        };
      return { items: [] };
    };
  type CatalogApp = NonNullable<Extract<Awaited<ReturnType<typeof capabilityServer.getCapabilityCatalogApp>>, { ok: true }>["data"]>;
  const registry = {
    spaces: {
      appId: "spaces",
      appName: "Spaces",
      appIcon: "ti ti-layout-kanban",
      appDescription: "Spaces",
      manifest: {
        ...currentLibrary.manifest,
        appId: "spaces",
        types: [
          { localId: "space", title: "Space", description: "One space.", icon: "ti ti-layout-kanban" },
          { localId: "task", title: "Aufgabe", description: "One task." },
        ],
        actions: [{ ...currentLibrary.manifest.actions[0]!, localId: "task.create", title: "Aufgabe erstellen" }],
        queries: [],
        resourcePages: [
          { type: "space", path: "/app/spaces/:id" },
          { type: "task", path: "/app/spaces/:space?item=:id" },
        ],
      },
    },
  };
  const load = async (
    permission: "editor" | "reader",
    query = "",
    run = failedRun,
    firstCall = policyCall,
    checkedManifest: unknown = manifest,
    cloudTimeZone?: string,
    roles: string[] = ["user"],
    /** Version words Core answers instead of the default, and other apps' answers by `app.capability`. */
    overrides: {
      pages?: unknown;
      words?: (versionId: string) => unknown;
      apps?: Record<string, unknown>;
      spaces?: CatalogApp;
      /** The runs Core lists instead of the one run, and the page's design. */
      runs?: (typeof failedRun)[];
      ui?: "v2";
      onRead?: (capability: string) => void;
      /** Core refuses these capabilities. */
      refused?: string[];
      /** Core's answer by capability, over the default; null fails that read. */
      core?: Record<string, unknown>;
      /** The person's profile; null: no person on the request. */
      profile?: "user" | "guest" | null;
    } = {},
  ) => {
    const appCalls: string[] = [];
    const coreCalls: string[] = [];
    const listInputs: unknown[] = [];
    const invoke = spyOn(capabilityServer, "invokeCapabilityWithDataSchema").mockImplementation(async (invocation, schema) => {
      if (invocation.appId !== "core") {
        const key = `${invocation.appId}.${invocation.capabilityId}`;
        appCalls.push(key);
        const answer = overrides.apps?.[key];
        if (answer) return { ok: true, data: capabilityResultSchema(schema).parse(answer) };
        return { ok: false, error: { code: "APP_UNAVAILABLE", message: "Another app was asked", status: 503 } };
      }
      overrides.onRead?.(invocation.capabilityId);
      coreCalls.push(invocation.capabilityId);
      if (overrides.refused?.includes(invocation.capabilityId))
        return { ok: false, error: { code: "CAPABILITY_UNAVAILABLE", message: "Core refused", status: 503 } };
      const input = invocation.input as { content?: unknown; cursor?: number; versionId?: string };
      if (invocation.capabilityId === "code.run.list") listInputs.push(invocation.input);
      const answer = overrides.core?.[invocation.capabilityId];
      if (answer === null) return { ok: false, error: { code: "CORE_UNAVAILABLE", message: "Core did not answer", status: 503 } };
      const data =
        answer !== undefined
          ? answer
          : invocation.capabilityId === "code.version.words" && overrides.words
            ? overrides.words(input.versionId ?? V4)
            : invocation.capabilityId === "code.run.list" && overrides.runs
              ? { items: overrides.runs, nextCursor: null }
              : core(permission, run, firstCall, checkedManifest)(invocation.capabilityId, input);
      return {
        ok: true,
        data: capabilityResultSchema(schema).parse({
          data:
            invocation.capabilityId === "code.version.read" && overrides.pages !== undefined
              ? { ...VersionReadSchema.parse(data), pages: overrides.pages }
              : data,
        }),
      };
    });
    const catalog = spyOn(capabilityServer, "getCapabilityCatalogApp").mockImplementation(async (appId) => ({
      ok: true,
      data: appId === "spaces" ? (overrides.spaces ?? registry.spaces) : null,
    }));
    const fetched = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        async () => {
          throw new Error("The Code page fetched something");
        },
        { preconnect: globalThis.fetch.preconnect },
      ),
    );
    const request = new Request(`https://cloud.test/app/mail/Mb4kd2/code${query}`, {
      headers: cloudTimeZone ? { Cookie: "cloud.timezone=Pacific/Auckland" } : {},
    });
    const variables: Record<string, unknown> = {
      settings: { app: { timezone: cloudTimeZone } },
      actor: { kind: "user", sessionKind: "web" },
      credentialKind: "session",
      user:
        overrides.profile === null
          ? undefined
          : { id: "00000000-0000-4000-8000-0000000000a1", roles, profile: overrides.profile ?? "user" },
      runtime: { apps: [] },
    };
    const c = {
      req: { url: request.url, raw: request, header: (name: string) => request.headers.get(name) ?? undefined },
      get: (key: string) => variables[key],
    } as unknown as Context;
    try {
      const data = await loadCodePage(c, {
        owner: { ref: { type: "mail.mailbox", id: "Mb4kd2" }, title: "info@moebel-beispiel.de" },
        href: "/app/mail/Mb4kd2/code",
        canManageOwner: permission === "editor",
        ...(overrides.ui ? { ui: overrides.ui } : {}),
      });
      return { data, appCalls, coreCalls, listInputs, fetches: fetched.mock.calls.length };
    } finally {
      invoke.mockRestore();
      catalog.mockRestore();
      fetched.mockRestore();
    }
  };

  test("the head's failures come from Core's grouped count of seven days, and stay unknown when Core cannot answer", async () => {
    const { data, coreCalls } = await load("reader");
    if (data.state.kind !== "ready") throw new Error("Expected ready page");
    // Core's count, not the loaded runs: one failed run is loaded, Core counts three.
    expect(data.state.failures).toEqual({ count: 3, latest: { id: failedRun.id, createdAt: failedRun.createdAt } });
    expect(coreCalls.filter((call) => call === "code.run.failures")).toEqual(["code.run.failures"]);
    const refused = await load("reader", "?tab=runs", failedRun, policyCall, manifest, undefined, ["user"], {
      refused: ["code.run.failures"],
    });
    if (refused.data.state.kind !== "ready") throw new Error("Expected ready page");
    expect(refused.data.state.failures).toBeNull();
  });

  test("the active manifest starts with the version list, without a separate round trip", async () => {
    const firstBatch: string[] = [];
    let listPending = false;
    const { data } = await load("reader", "?tab=runs", failedRun, policyCall, manifest, undefined, ["user"], {
      ui: "v2",
      onRead: (capability) => {
        if (capability === "code.version.list") {
          listPending = true;
          queueMicrotask(() => {
            listPending = false;
          });
        }
        if (listPending) firstBatch.push(capability);
      },
    });
    expect(data.state.kind).toBe("ready");
    expect(firstBatch).toContain("code.version.read");
  });

  test("manifest reads carry Core's page selection and titles unchanged; another version's projection is ignored", async () => {
    const checkedManifest = {
      ...manifest,
      entrypoints: [{ kind: "route", entrypoint: "home", route: { method: "GET", path: "/", public: false, page: true }, cron: null }],
    };
    const pages = {
      versionId: V4,
      homeUrl: "/code/c_3mfa/",
      pages: [{ entrypoint: "home", title: "Vom Server benannt", path: "/", isRoot: true, href: "/code/c_3mfa/" }],
    };
    const { data } = await load("reader", "", failedRun, policyCall, checkedManifest, undefined, ["user"], { pages });
    if (data.state.kind !== "ready") throw new Error("Expected ready page");
    expect(data.state.pages).toEqual(pages);
    expect(data.state.automations![0]!.pageLink).toEqual(pages.pages[0]);
    const missing = await load("reader", "", failedRun, policyCall, checkedManifest);
    if (missing.data.state.kind !== "ready") throw new Error("Expected ready page");
    expect(missing.data.state.pages).toBeNull();
    expect(missing.data.state.automations![0]!.pageLink).toBeUndefined();
    const stale = await load("reader", "", failedRun, policyCall, checkedManifest, undefined, ["user"], {
      pages: { ...pages, versionId: "00000000-0000-4000-8000-000000000005" },
    });
    if (stale.data.state.kind !== "ready") throw new Error("Expected ready page");
    expect(stale.data.state.pages).toBeNull();
    expect(stale.data.state.automations![0]!.pageLink).toBeUndefined();
  });

  test("the routes tab reads Core's route counts in one call; no other tab and no unreadable manifest asks for them", async () => {
    const checkedManifest = {
      ...manifest,
      entrypoints: [{ kind: "route", entrypoint: "home", route: { method: "GET", path: "/", public: false, page: true }, cron: null }],
    };
    const routes = await load("reader", "?tab=routes", failedRun, policyCall, checkedManifest);
    if (routes.data.state.kind !== "ready") throw new Error("Expected ready page");
    expect(routes.coreCalls.filter((call) => call === "code.run.routes")).toEqual(["code.run.routes"]);
    expect(routes.data.state.routeCounts).toEqual({ items: [{ entrypoint: "home", calls: 12, failed: 1 }], truncated: false });
    for (const query of ["", "?tab=runs", "?tab=rights"]) {
      const other = await load("reader", query, failedRun, policyCall, checkedManifest);
      expect(other.coreCalls).not.toContain("code.run.routes");
      if (other.data.state.kind !== "ready") throw new Error("Expected ready page");
      expect(other.data.state.routeCounts).toBeUndefined();
    }
    // A manifest that cannot be read shows the error; there is nothing to count.
    const unreadable = await load("reader", "?tab=routes", failedRun, policyCall, { entrypoints: "broken" });
    expect(unreadable.coreCalls).not.toContain("code.run.routes");
    // ...and hands out no route URLs.
    expect(unreadable.data.state.kind === "ready" ? unreadable.data.state.routeLinks : undefined).toBeUndefined();
  });

  // sol review of #5720: the v2 overview took each automation's last run from the newest 30 runs of the whole Code, so
  // a weekly automation behind a frequent one read "none yet", and a fresh failure lost its sentence once a later run
  // of another automation succeeded. Core's automation list names every automation's newest run with why it failed.
  test("the v2 overview names each automation's newest run from Core, also a weekly one behind 30 runs of a frequent one", async () => {
    setSystemTime(new Date("2026-11-14T12:00:00.000Z"));
    try {
      const mixed = {
        ...manifest,
        entrypoints: [
          { kind: "schedule", entrypoint: "sortieren", cron: "*/15 * * * *" },
          { kind: "schedule", entrypoint: "wochenbericht", cron: "0 7 * * 1" },
        ],
      };
      const WEEKLY = "2284a1b2-0000-4000-8000-0000000000ff";
      const frequent = Array.from({ length: 30 }, (_, index) => ({
        ...failedRun,
        id: `2284a1b2-0000-4000-8000-${String(index).padStart(12, "0")}`,
        entrypoint: "sortieren",
        state: "succeeded",
        outcome: null,
        firstRefusedCallOrdinal: null,
        createdAt: new Date(Date.parse("2026-11-14T11:45:00.000Z") - index * 15 * 60_000).toISOString(),
      }));
      const automationList = {
        codeId: "c_3mfa",
        items: [
          {
            entrypoint: "sortieren",
            kind: "schedule",
            cron: "*/15 * * * *",
            nextRunAt: null,
            missingTargets: [],
            lastRun: { id: frequent[0]!.id, state: "succeeded" as const, createdAt: frequent[0]!.createdAt, endedAt: null, reason: null },
          },
          {
            entrypoint: "wochenbericht",
            kind: "schedule",
            cron: "0 7 * * 1",
            nextRunAt: null,
            missingTargets: [],
            // Yesterday, older than every run on the first page of the Code's runs.
            lastRun: {
              id: WEEKLY,
              state: "failed" as const,
              createdAt: "2026-11-13T06:00:00.000Z",
              endedAt: "2026-11-13T06:00:04.000Z",
              reason: "Limit für automatische Wiederholungen erreicht",
            },
          },
        ],
        removedTargets: [],
      };
      const runList = { items: frequent, nextCursor: "next" };
      const { data } = await load("editor", "", failedRun, policyCall, mixed, undefined, ["user"], {
        core: { "code.run.list": runList, "code.automation.list": automationList },
      });
      if (data.state.kind !== "ready") throw new Error("Expected ready page");
      const weekly = data.state.automations!.find((automation) => automation.entrypoint === "wochenbericht")!;
      expect(weekly.latestRun).toEqual(automationList.items[1]!.lastRun);
      // The run the page loaded holds no run of the weekly automation; the old source said "none".
      expect(weekly.lastRun).toBeNull();
      const overview = visibleText(
        renderMarkup(() =>
          createComponent(LocaleProvider, {
            locale: "de",
            get children() {
              return createComponent(CodeProject, { data });
            },
          }),
        ),
      );
      expect(overview).not.toContain("noch keiner");
      expect(overview).toContain("Limit für automatische Wiederholungen erreicht");
      // The harness has no Cloud time zone, so times read in UTC.
      expect(overview).toContain("Fehlgeschlagen, gestern 06:00");

      // Without Core's answer the row does not guess from the loaded runs.
      const silent = await load("editor", "", failedRun, policyCall, mixed, undefined, ["user"], {
        core: { "code.run.list": runList, "code.automation.list": null },
      });
      if (silent.data.state.kind !== "ready") throw new Error("Expected ready page");
      expect(silent.data.state.automations!.map((automation) => automation.latestRun)).toEqual(["unavailable", "unavailable"]);
      const unknown = visibleText(
        renderMarkup(() =>
          createComponent(LocaleProvider, {
            locale: "de",
            get children() {
              return createComponent(CodeProject, { data: silent.data });
            },
          }),
        ),
      );
      expect(unknown.match(/nicht verfügbar/g)).toHaveLength(2);
      expect(unknown).not.toContain("noch keiner");
    } finally {
      setSystemTime();
    }
  });

  test("overview route URLs come from one projection under the page-link selection, for each kind of viewer", async () => {
    const checkedManifest = {
      ...manifest,
      entrypoints: [
        { kind: "route", entrypoint: "home", route: { method: "GET", path: "/", public: false, page: true }, cron: null },
        { kind: "route", entrypoint: "export", route: { method: "GET", path: "/export.csv", public: false, page: false }, cron: null },
        { kind: "route", entrypoint: "send", route: { method: "POST", path: "/send", public: false }, cron: null },
        // A valid route path that starts with the Code prefix's own word: a route of this Code, never another address.
        { kind: "route", entrypoint: "import", route: { method: "POST", path: "/code/import", public: false }, cron: null },
      ],
    };
    // Core's page projection as it answers each viewer: the private page for a member, nothing for anyone else.
    const memberPages = {
      versionId: V4,
      homeUrl: "/code/c_3mfa/",
      pages: [{ entrypoint: "home", title: null, path: "/", isRoot: true, href: "/code/c_3mfa/" }],
    };
    const noPages = { versionId: V4, homeUrl: null, pages: [] };
    const member = await load("reader", "", failedRun, policyCall, checkedManifest, undefined, ["user"], { pages: memberPages });
    if (member.data.state.kind !== "ready") throw new Error("Expected ready page");
    expect(member.data.state.routeLinks).toEqual({
      base: "/code/c_3mfa",
      items: [
        { entrypoint: "home", href: "/code/c_3mfa/" },
        { entrypoint: "export", href: "/code/c_3mfa/export.csv" },
        { entrypoint: "send", href: "/code/c_3mfa/send" },
        { entrypoint: "import", href: "/code/c_3mfa/code/import" },
      ],
    });
    for (const profile of ["guest", null] as const)
      for (const permission of ["reader", "editor"] as const) {
        const other = await load(permission, "", failedRun, policyCall, checkedManifest, undefined, ["user"], { pages: noPages, profile });
        if (other.data.state.kind !== "ready") throw new Error("Expected ready page");
        expect(other.data.state.routeLinks).toBeNull();
        // No route URL anywhere: not the base, not a page link, not the home page, not another route.
        expect(JSON.stringify(other.data)).not.toContain("/code/c_3mfa");
      }
    // Other tabs keep Core's page links for the head, but get no overview copy-link projection.
    const runs = await load("reader", "?tab=runs", failedRun, policyCall, checkedManifest, undefined, ["user"], { pages: memberPages });
    if (runs.data.state.kind !== "ready") throw new Error("Expected ready page");
    expect(runs.data.state.pages).toEqual(memberPages);
    expect(runs.data.state.routeLinks).toBeUndefined();
    // The v2 routes tab shows the same route table, so it gets the same projection.
    const routesTab = await load("reader", "?tab=routes", failedRun, policyCall, checkedManifest, undefined, ["user"], {
      pages: memberPages,
    });
    if (routesTab.data.state.kind !== "ready") throw new Error("Expected ready page");
    expect(routesTab.data.state.routeLinks).toEqual(member.data.state.routeLinks);
  });

  test("a route whose URL cannot be built is listed without one and leaves the overview standing", () => {
    const automation = {
      entrypoint: "odd",
      kind: "route" as const,
      route: { method: "GET", path: "/../x", public: false },
      cron: null,
      isNew: false,
      lastRun: null,
    };
    expect(linkedRoutes("c_3mfa", [automation])).toEqual([]);
  });

  // #77: Core's owner check spent its one child Query on the mailbox, so it could not read the Space and kept only
  // its reference. The page reads that target itself, as the person, through the same readers as the latest results.
  test("a target Core could not read in its owner child call is still named, and only when the person may read it", async () => {
    const withTarget = (versionId: string) => {
      const base = versionWords(versionId);
      return {
        ...base,
        mayDo: {
          items: [
            {
              text: "Aufgabe erstellen · ein Ziel vom Typ Space",
              app: "Spaces",
              target: { ref: { type: "spaces.space", id: "GPzX93" }, text: "Aufgabe erstellen · Space „{name}“" },
            },
          ],
          more: 0,
          moreText: null,
        },
      };
    };
    const spaces: CatalogApp = {
      ...registry.spaces,
      manifest: {
        ...registry.spaces.manifest,
        types: registry.spaces.manifest.types.map((type) => (type.localId === "space" ? { ...type, reader: "space.read" } : type)),
        queries: [{ ...currentLibrary.manifest.queries[0]!, localId: "space.read", title: "Space lesen" }],
      },
    };
    const readable = await load("reader", "", failedRun, policyCall, manifest, undefined, ["user"], {
      words: withTarget,
      spaces,
      apps: {
        "spaces.space.read": {
          data: { view: { title: "Logistik", permission: "read" } },
          links: [{ rel: "open", href: "/app/spaces/GPzX93" }],
        },
      },
    });
    if (readable.data.state.kind !== "ready") throw new Error("Expected a ready page");
    expect(readable.data.state.words?.current?.mayDo.items).toEqual([
      expect.objectContaining({ text: "Aufgabe erstellen · Space „Logistik“", href: "/app/spaces/GPzX93" }),
    ]);
    expect(readable.appCalls).toEqual(["spaces.space.read"]);
    const page = renderMarkup(() =>
      createComponent(LocaleProvider, {
        locale: "de",
        get children() {
          return createComponent(CodePage, { data: readable.data });
        },
      }),
    );
    // The place reads as quiet text with its kind, never a link (v12 picture 19).
    expect(page).toContain("Spaces · Space „Logistik“");
    expect(page).not.toContain('href="/app/spaces/GPzX93"');
    // Without the right the row keeps Core's type-only words, without a link or the reference.
    const hidden = await load("reader", "", failedRun, policyCall, manifest, undefined, ["user"], { words: withTarget, spaces });
    if (hidden.data.state.kind !== "ready") throw new Error("Expected a ready page");
    const [row] = hidden.data.state.words?.current?.mayDo.items ?? [];
    expect(row?.text).toBe("Aufgabe erstellen · ein Ziel vom Typ Space");
    expect(row).not.toHaveProperty("href");
    const hiddenPage = renderMarkup(() =>
      createComponent(LocaleProvider, {
        locale: "de",
        get children() {
          return createComponent(CodePage, { data: hidden.data });
        },
      }),
    );
    expect(hiddenPage).toContain("ein Ziel vom Typ Space");
    expect(hiddenPage).not.toMatch(/GPzX93|\{name\}/);
  });

  test("an omitted schedule zone displays the Cloud default even with a different visitor zone", async () => {
    const at = "2026-12-01T09:15:30Z";
    const { data } = await load(
      "editor",
      "",
      failedRun,
      policyCall,
      {
        ...manifest,
        entrypoints: [{ kind: "schedule", entrypoint: "lieferungenEintragen", cron: null, at }],
      },
      "America/New_York",
    );
    if (data.state.kind !== "ready") throw new Error("Expected ready page");
    expect(data.state.automations?.[0]).toMatchObject({ at, timeZone: "America/New_York" });
    // Core's read model names the timing; without it the page says the same instant with its zone itself.
    data.state.automations![0]!.timingText = undefined;
    const markup = renderMarkup(() => createComponent(CodePage, { data }));
    expect(markup).toContain("(America/New_York)");
    expect(markup).not.toContain("(undefined)");
  });

  for (const locale of ["de", "en"]) {
    test(`${locale}: an exhausted attempt budget has its own run notice`, async () => {
      const { data } = await load(
        "editor",
        `?tab=runs&run=${RUN}`,
        { ...failedRun, firstRefusedCallOrdinal: null },
        { ...policyCall, capability: "core.ai.decide", result: { ok: false, error: { code: "code_ai_budget_limit" } } },
      );
      if (data.state.kind !== "ready") throw new Error("Expected ready page");
      expect(data.state.run?.refusal).toMatchObject({ code: "code_ai_budget_limit" });
      const markup = renderMarkup(() =>
        createComponent(LocaleProvider, {
          locale,
          get children() {
            return createComponent(CodePage, { data });
          },
        }),
      );
      expect(markup).toContain(
        locale === "de" ? "KI-Budget dieses Code-Versuchs ist verbraucht" : "Code AI budget for this attempt is spent",
      );
      expect(markup).not.toContain(locale === "de" ? "Die Richtlinie erlaubt das nicht" : "The policy does not allow this");
      expect(markup).not.toContain(locale === "de" ? "Die Richtlinie für Code legt" : "The Cloud admin sets the policy");
    });
  }

  for (const locale of ["de", "en"]) {
    test(`${locale}: a call into the chat of a shared agent names the rule and no missing right`, async () => {
      const { data } = await load(
        "editor",
        `?tab=runs&run=${RUN}`,
        { ...failedRun, firstRefusedCallOrdinal: null },
        {
          ...policyCall,
          capability: "core.ai.chat.send",
          refusalKind: "chat_of_shared_agent",
          result: { ok: false, error: { code: "chat_of_shared_agent" } },
        },
      );
      if (data.state.kind !== "ready") throw new Error("Expected ready page");
      expect(data.state.run?.refusal).toMatchObject({ kind: "chat_of_shared_agent" });
      const markup = renderMarkup(() =>
        createComponent(LocaleProvider, {
          locale,
          get children() {
            return createComponent(CodePage, { data });
          },
        }),
      );
      expect(markup).toContain(
        locale === "de"
          ? "Der Code darf nicht in den Chat eines geteilten Agenten schreiben."
          : "The Code may not write into the chat of a shared agent.",
      );
      expect(markup).toContain(
        locale === "de"
          ? "Code schreibt nur in Chats von Agenten, die dir allein gehören."
          : "Code writes only into chats of agents that belong to you alone.",
      );
      for (const wrong of locale === "de"
        ? ["Keine Berechtigung", "Kein Zugriff", "Wer das Ziel verwaltet"]
        : ["No permission", "No access", "manages the target"])
        expect(markup).not.toContain(wrong);
    });
  }

  test("an editor reads the refused call once at Core; the page asks no other app and names targets by type and ID", async () => {
    const { data, appCalls, coreCalls, fetches } = await load("editor");
    expect(appCalls).toEqual([]);
    expect(fetches).toBe(0);
    // One read of the refused run at Core, however many targets the page lists.
    expect(coreCalls.filter((call) => call === "code.run.read")).toEqual(["code.run.read"]);
    if (data.state.kind !== "ready") throw new Error(`Expected a ready page, got ${data.state.kind}`);
    expect(data.state.refusal).toEqual({
      kind: "target_refused",
      runId: RUN,
      versionId: V4,
      call: {
        capability: "spaces.task.create",
        title: "Aufgabe erstellen",
        target: {
          key: "spaces.space\u0000k7qm2x9a",
          ref: space,
          title: null,
          typeTitle: "Space",
          icon: "ti ti-layout-kanban",
          own: false,
          href: "/app/spaces/k7qm2x9a",
        },
      },
    });
    // A task's page needs its space too, so it is listed by ID only.
    expect(data.state.targets?.find((row) => row.target.ref.type === "spaces.task")?.target).toMatchObject({ href: null, title: null });
    expect(JSON.stringify(data)).not.toContain('"missing"');
  });

  test("v2's runs tab lists a page of 50 without a sentence per run, by automation, and opens the first run it lists", async () => {
    const other = {
      ...failedRun,
      id: "00000000-0000-4000-8000-0000000000b2",
      entrypoint: "anderes",
      state: "succeeded",
      outcome: "succeeded",
    };
    const later = { ...other, createdAt: "2026-11-01T09:00:00.000Z" };
    const runs = [later, failedRun];
    const words = (calls: string[]) => calls.filter((id) => id === "code.run.words").length;
    const v1 = await load("editor", "?tab=runs", failedRun, policyCall, manifest, undefined, ["user"], { runs });
    expect(v1.listInputs).toEqual([expect.objectContaining({ limit: 30 })]);
    expect(words(v1.coreCalls)).toBe(2);
    const v2 = await load("editor", "?tab=runs&automation=lieferungenEintragen", failedRun, policyCall, manifest, undefined, ["user"], {
      runs,
      ui: "v2",
    });
    expect(v2.listInputs).toEqual([expect.objectContaining({ limit: 50 })]);
    // Only the chosen run reads its sentence: the page costs the same for 1 or 50 listed runs.
    expect(words(v2.coreCalls)).toBe(1);
    expect(v2.coreCalls.filter((id) => id === "code.run.read")).toHaveLength(1);
    if (v2.data.state.kind !== "ready") throw new Error(`Expected a ready page, got ${v2.data.state.kind}`);
    expect(v2.data.state.runAutomation).toBe("lieferungenEintragen");
    expect(v2.data.state.run?.run.id).toBe(RUN);
  });

  test("a direct run switch reads five calls in one request alongside the list, chart and words", async () => {
    const firstBatch: string[] = [];
    let pending = true;
    const calls = Array.from({ length: 5 }, (_, i) => ({ ...policyCall, ordinal: i + 1 }));
    const { data, coreCalls } = await load("editor", `?tab=runs&run=${RUN}`, failedRun, policyCall, manifest, undefined, ["user"], {
      ui: "v2",
      runs: [],
      core: {
        "code.run.read": { run: failedRun, contents: { input: null, inputChunked: false, content: null, calls, nextCursor: null } },
      },
      onRead: (id) => {
        if (id === "code.run.list")
          queueMicrotask(() => {
            pending = false;
          });
        if (pending) firstBatch.push(id);
      },
    });
    expect(firstBatch).toEqual(
      expect.arrayContaining(["code.run.list", "code.run.read", "code.run.words", "code.run.days", "code.version.words"]),
    );
    expect(coreCalls.filter((id) => id === "code.run.read")).toHaveLength(1);
    if (data.state.kind !== "ready") throw new Error("Expected a ready page");
    expect(data.state.run?.calls?.map((call) => call.ordinal)).toEqual([1, 2, 3, 4, 5]);
  });

  test("the run's detail names the same recorded target refusal as the overview, even after an earlier policy refusal", async () => {
    const { data, appCalls } = await load("editor", `?tab=runs&run=${RUN}`);
    expect(appCalls).toEqual([]);
    if (data.state.kind !== "ready") throw new Error(`Expected a ready page, got ${data.state.kind}`);
    expect(data.state.run?.refusal).toMatchObject({
      kind: "target_refused",
      call: { capability: "spaces.task.create", target: { ref: space } },
    });
  });

  test("the rights tab looks the Code account up at most once, only for an owner manager after a target refusal", async () => {
    const lookups = (calls: string[]) => calls.filter((call) => call === "code.owner.account").length;
    // A person request with its cookie, as the lookup accepts only root person requests.
    const rights = await load("editor", "?tab=rights", failedRun, policyCall, manifest, "Pacific/Auckland");
    expect(lookups(rights.coreCalls)).toBe(1);
    expect(rights.appCalls).toEqual([]);
    if (rights.data.state.kind !== "ready") throw new Error(`Expected a ready page, got ${rights.data.state.kind}`);
    expect(rights.data.state.refusal?.call?.target?.ref).toEqual(space);
    // Core sends only the kind, and the page adds whose account it is.
    expect(rights.data.state.account).toEqual({ ...codeAccount, display: { ...codeAccount.display, serviceAccountOwner: "code" } });
    // Every other tab, a reader, and a run without a target refusal ask nothing.
    for (const query of ["", "?tab=runs", "?tab=routes", "?tab=code"])
      expect(lookups((await load("editor", query, failedRun, policyCall, manifest, "Pacific/Auckland")).coreCalls)).toBe(0);
    expect(lookups((await load("reader", "?tab=rights", failedRun, policyCall, manifest, "Pacific/Auckland")).coreCalls)).toBe(0);
    const succeeded = await load(
      "editor",
      "?tab=rights",
      { ...failedRun, state: "succeeded", outcome: "succeeded" },
      policyCall,
      manifest,
      "Pacific/Auckland",
    );
    expect(lookups(succeeded.coreCalls)).toBe(0);
    if (succeeded.data.state.kind !== "ready") throw new Error("Expected a ready page");
    expect(succeeded.data.state).not.toHaveProperty("account");
    // A request without the person's own credentials is refused before Core is asked; the tab keeps the handle.
    const bare = await load("editor", "?tab=rights");
    expect(lookups(bare.coreCalls)).toBe(0);
    if (bare.data.state.kind !== "ready") throw new Error("Expected a ready page");
    expect(bare.data.state.account).toBeNull();
  });

  test("a successful run whose refused call the code caught raises no notice and reads nothing more", async () => {
    const { data, appCalls, coreCalls } = await load("editor", "", { ...failedRun, state: "succeeded", outcome: "succeeded" });
    expect(appCalls).toEqual([]);
    expect(coreCalls).not.toContain("code.run.read");
    if (data.state.kind !== "ready") throw new Error(`Expected a ready page, got ${data.state.kind}`);
    expect(data.state.refusal).toBeNull();
  });

  test("a reader's page data carries no target ID of the refused call", async () => {
    const { data, appCalls } = await load("reader");
    expect(appCalls).toEqual([]);
    if (data.state.kind !== "ready") throw new Error(`Expected a ready page, got ${data.state.kind}`);
    expect(data.state.refusal).toEqual({ kind: "target_refused", runId: RUN, versionId: V4, call: null });
    // Targets from the reviewed manifest stay: readers may read the version's source, which names them anyway.
    // Operation titles name only operations those rows show, never the refused call.
    const shown = new Set([
      ...(data.state.targets ?? []).flatMap((row) => [...row.operations, ...row.newOperations]),
      ...(data.state.waitingTargets ?? []).flatMap((row) => row.operations),
      ...(data.state.diff?.permissions ?? []).map((permission) => permission.operation),
    ]);
    expect(Object.keys(data.state.operationLabels).filter((operation) => !shown.has(operation))).toEqual([]);
    const serialized = JSON.stringify({ ...data.state, targets: null, diff: null, waitingTargets: null, operationLabels: {} });
    expect(serialized).not.toContain("k7qm2x9a");
    expect(serialized).not.toContain("spaces.task.create");
  });

  test("the known path ?tab=versions&version= still opens that version, now in words, without reading its source", async () => {
    const { data, coreCalls } = await load("editor", `?tab=versions&version=${V4}`);
    if (data.state.kind !== "ready") throw new Error(`Expected a ready page, got ${data.state.kind}`);
    expect(data.tab).toBe("versions");
    expect(data.state.diff?.version.id).toBe(V4);
    expect(data.state.versionSelected).toBe(true);
    expect(data.state.words?.selected?.versionId).toBe(V4);
    expect(coreCalls).toContain("code.version.words");
    expect(coreCalls).not.toContain("code.version.diff");
    const page = renderedText(
      renderMarkup(() =>
        createComponent(LocaleProvider, {
          locale: "de",
          get children() {
            return createComponent(CodePage, { data });
          },
        }),
      ),
      " ",
    );
    expect(page).toContain("Version 4");
    expect(page).toContain("Die erste Version. Es gibt nichts zu vergleichen.");
    expect(page).toContain("Aufgabe erstellen · Space Logistik");
    expect(page).not.toContain("code.ts");
    expect(page).not.toContain("Diese Version konnte nicht geladen werden.");
  });

  test("the overview reads the Code in words: running version, this week's effects and the last run", async () => {
    const { data, coreCalls } = await load("editor");
    if (data.state.kind !== "ready") throw new Error(`Expected a ready page, got ${data.state.kind}`);
    expect(coreCalls).toContain("code.version.words");
    expect(coreCalls).toContain("code.activity.words");
    expect(coreCalls.filter((call) => call === "code.run.words")).toEqual(["code.run.words"]);
    expect(data.state.words?.current?.versionId).toBe(V4);
    // Each automation carries its timing in words from the same read model.
    expect(data.state.automations?.[0]?.timingText).toBe("Mo–Fr 08:00");
  });

  test("?tab=code is for editors: a reader lands on the overview, an editor gets the code tab's own data", async () => {
    const reader = await load("reader", "?tab=code");
    expect(reader.data.tab).toBe("overview");
    expect(reader.coreCalls).not.toContain("code.source.tab");
    const editor = await load("editor", "?tab=code");
    expect(editor.data.tab).toBe("code");
    if (editor.data.state.kind !== "ready") throw new Error("Expected a ready page");
    expect(editor.data.state.sourceTab).not.toBeUndefined();
  });

  test("F30: a Cloud admin without the editor right gets no code tab and no source, like any reader", async () => {
    // Core answers a Cloud admin who does not edit this Code as a reader; the page never widens that.
    const admin = await load("reader", "?tab=code", failedRun, policyCall, manifest, undefined, ["user", "admin"]);
    expect(admin.data.cloudAdmin).toBe(true);
    expect(admin.data.tab).toBe("overview");
    expect(admin.coreCalls).not.toContain("code.source.tab");
    const markup = renderMarkup(() =>
      createComponent(LocaleProvider, {
        locale: "de",
        get children() {
          return createComponent(CodePage, { data: admin.data });
        },
      }),
    );
    expect(markup).not.toContain("?tab=code");
    expect(markup).not.toContain("data-code-source-region");
    expect(markup).not.toContain("k2b-code-diff");
  });

  test("a failed read model is a part that did not load, never an empty one", async () => {
    const { data } = await load("editor", "", failedRun, policyCall, manifest);
    if (data.state.kind !== "ready") throw new Error("Expected a ready page");
    // The mock answers the activity read model with nothing it can parse.
    expect(data.state.words?.activity).toBeNull();
    const page = renderedText(
      renderMarkup(() => createComponent(CodePage, { data })),
      " ",
    );
    expect(page).toContain("This part could not be loaded. Nothing changes for the automation.");
  });
});

test("the real Code page loader retains the handle before the first run", async () => {
  const unavailable = { ok: false as const, error: { code: "UNAVAILABLE", message: "Not needed", status: 503 as const } };
  const catalog = spyOn(capabilityProvider, "getCapabilityCatalogApp").mockResolvedValue({ ok: true, data: null });
  const origin = spyOn(coreLocation, "coreOrigin").mockResolvedValue("http://core.test");
  const network = spyOn(globalThis, "fetch").mockRejectedValue(new Error("No app calls in fixture"));
  const invoke = spyOn(capabilityProvider, "invokeCapabilityWithDataSchema").mockImplementation(async (invocation, schema) => {
    if (invocation.capabilityId !== "code.list") return unavailable;
    return {
      ok: true,
      data: capabilityResultSchema(schema).parse({
        data: {
          items: [
            {
              id: "c_fixture",
              title: "Code",
              serviceAccountHandle: "code-7k2q9m4xwt",
              state: "draft",
              activeVersionId: null,
              pauseReason: null,
              permission: "editor",
            },
          ],
          nextCursor: null,
        },
      }),
    };
  });
  try {
    const routes = new Hono().get("/code", async (c) =>
      c.json(
        await loadCodePage(c, {
          owner: { ref: { type: "demo.item", id: "fixture" }, title: "Fixture" },
          href: "/code",
          canManageOwner: true,
        }),
      ),
    );
    const response = await routes.request("http://example.test/code");
    const page = await response.json();
    expect(page.state.kind).toBe("ready");
    expect(page.state.code.serviceAccountHandle).toBe("code-7k2q9m4xwt");
    expect(page.owner).not.toHaveProperty("handle");
  } finally {
    invoke.mockRestore();
    catalog.mockRestore();
    origin.mockRestore();
    network.mockRestore();
  }
});

test("a resource Code the person may not see reads only the pages Core lets them open", async () => {
  const unavailable = { ok: false as const, error: { code: "UNAVAILABLE", message: "Not needed", status: 503 as const } };
  const pages = {
    pages: [{ entrypoint: "route:rueckruf", title: "Rückruf bestätigen", path: "/rueckruf", isRoot: false, href: "/code/c_3mfa/rueckruf" }],
    hasMore: false,
  };
  const catalog = spyOn(capabilityProvider, "getCapabilityCatalogApp").mockResolvedValue({ ok: true, data: null });
  const origin = spyOn(coreLocation, "coreOrigin").mockResolvedValue("http://core.test");
  const network = spyOn(globalThis, "fetch").mockRejectedValue(new Error("No app calls in fixture"));
  const asked: { capability: string; input: unknown }[] = [];
  let pagesAnswer: "pages" | "failed" | "stalled" = "pages";
  let forwarded: AbortSignal | undefined;
  const invoke = spyOn(capabilityProvider, "invokeCapabilityWithDataSchema").mockImplementation(async (invocation, schema, options) => {
    asked.push({ capability: invocation.capabilityId, input: invocation.input });
    if (invocation.capabilityId === "code.list")
      return { ok: true, data: capabilityResultSchema(schema).parse({ data: { items: [], nextCursor: null } }) };
    if (invocation.capabilityId === "code.owner.pages" && pagesAnswer === "pages")
      return { ok: true, data: capabilityResultSchema(schema).parse({ data: pages }) };
    if (invocation.capabilityId === "code.owner.pages" && pagesAnswer === "stalled") {
      forwarded = options?.signal;
      // A Core that never answers, even ignoring cancellation, must not hold the page open.
      return new Promise<never>(() => {});
    }
    return unavailable;
  });
  const owner = { ref: { type: "demo.item", id: "fixture" }, title: "Fixture" };
  try {
    const routes = new Hono().get("/code", async (c) => c.json(await loadCodePage(c, { owner, href: "/code", canManageOwner: false })));
    const page = await (await routes.request("http://example.test/code")).json();
    expect(page.state).toEqual({ kind: "no-access", pages });
    expect(asked.map((call) => call.capability).filter((id) => id.startsWith("code."))).toEqual(["code.list", "code.owner.pages"]);
    expect(asked.find((call) => call.capability === "code.owner.pages")?.input).toEqual({ owner: owner.ref });
    // Without an answer about the pages, the page leaves them out instead of failing.
    pagesAnswer = "failed";
    const without = await (await routes.request("http://example.test/code")).json();
    expect(without.state).toEqual({ kind: "no-access", pages: null });
    // A stalled answer ends at the navigation budget (as in the sidebar): the page renders without the pages.
    pagesAnswer = "stalled";
    const stalled = await (await routes.request("http://example.test/code")).json();
    expect(stalled.state).toEqual({ kind: "no-access", pages: null });
    expect(forwarded?.aborted).toBe(true);
    // A host that already asked for the pages (its navigation) passes that answer: Core is asked once per request.
    asked.length = 0;
    const shared = new Hono().get("/code", async (c) =>
      c.json(await loadCodePage(c, { owner, href: "/code", canManageOwner: false, ownerPages: Promise.resolve(pages) })),
    );
    const reused = await (await shared.request("http://example.test/code")).json();
    expect(reused.state).toEqual({ kind: "no-access", pages });
    expect(asked.map((call) => call.capability).filter((id) => id.startsWith("code."))).toEqual(["code.list"]);
  } finally {
    invoke.mockRestore();
    catalog.mockRestore();
    origin.mockRestore();
    network.mockRestore();
  }
});

test("a legacy version entry shows the reconfirmation hint", () => {
  const fixture = codePageFixture("overview");
  if (fixture.state.kind !== "ready") throw new Error("Expected ready fixture");
  fixture.state.code.needsReconfirmation = true;
  const rendered = renderMarkup(() =>
    createComponent(LocaleProvider, {
      locale: "de",
      get children() {
        return createComponent(CodePage, { data: fixture });
      },
    }),
  );
  expect(rendered).toContain("Neu bestätigen");
  expect(rendered).toContain("Beim Wechsel pausiert der alte Eintrag.");
});

test("failed event delivery remains visible by its event and only an active editor can retry it", () => {
  const page = (permission: "editor" | "reader", state: "active" | "paused", outcome = "code_event_backlog_full") => {
    const data = codePageFixture("runs", "en");
    if (data.state.kind !== "ready") throw new Error("Missing ready fixture");
    data.state.permission = permission;
    data.state.code.state = state;
    data.state.runs = {
      ...data.state.runs!,
      eventDeliveries: [
        {
          id: "11111111-1111-4111-8111-111111111111",
          eventId: "22222222-2222-4222-8222-222222222222",
          eventType: "fixture.changed",
          state: "failed",
          code: outcome,
          attempts: 8,
          createdAt: "2026-11-14T12:00:00Z",
        },
      ],
    };
    return renderMarkup(() =>
      createComponent(LocaleProvider, {
        locale: "en",
        get children() {
          return createComponent(CodePage, { data });
        },
      }),
    );
  };
  const markup = page("editor", "active");
  // Named by what happened, never by its type or a stable code.
  expect(markup).not.toContain("fixture.changed");
  expect(markup).not.toContain("code_event_backlog_full");
  expect(markup).toContain("Delivery failed");
  expect(markup).toContain("Retry delivery");
  expect(page("reader", "active")).not.toContain("Retry delivery");
  expect(page("editor", "paused")).not.toContain("Retry delivery");
  const revoked = page("editor", "active", "resource_access_revoked");
  expect(revoked).toContain("can no longer read the event place");
  expect(revoked).toContain("Retry delivery");
});

test.each(["de", "en"])("Code page shows database use, storage and export in what it may do in %s", (locale) => {
  const data = codePageFixture("overview", locale);
  if (data.state.kind !== "ready") throw new Error("Missing fixture");
  data.state.databaseUsed = true;
  data.state.code.database = {
    bytes: 1048576,
    limit: 104857600,
    state: "ready",
    canExport: true,
    owner: { reserved: 209715200, limit: 1048576000 },
  };
  const markup = () =>
    renderMarkup(() =>
      createComponent(LocaleProvider, {
        locale,
        get children() {
          return createComponent(CodePage, { data });
        },
      }),
    );
  const page = renderedText(markup(), " ");
  expect(page).toContain(locale === "de" ? "Eigene Daten merken" : "Remember its own data");
  expect(page).toContain(locale === "de" ? "Datenbank: 1,00 MB von 100,00 MB" : "Database: 1.00 MB of 100.00 MB");
  expect(page).toContain(
    locale === "de"
      ? "Reservierte Kapazität des Besitzers: 200,00 MB von 1.000,00 MB"
      : "Owner reserved capacity: 200.00 MB of 1,000.00 MB",
  );
  expect(markup()).toContain(`/api/code/authoring/database/${data.state.code.id}/export`);
  data.state.code.database.canExport = false;
  expect(markup()).not.toContain(`/api/code/authoring/database/${data.state.code.id}/export`);
});

test.each(["de", "en"])("an unused database keeps its deletion date and confirmed delete control in %s", (locale) => {
  const data = codePageFixture("overview", locale);
  if (data.state.kind !== "ready") throw new Error("Expected ready fixture");
  data.state.code.database = {
    bytes: 4096,
    limit: 104857600,
    state: "ready",
    canExport: true,
    unused: {
      since: "2026-11-01T12:00:00.000Z",
      deleteAt: "2026-12-01T12:00:00.000Z",
      namespace: "code_c_test_incarnation",
      canDelete: true,
    },
  };
  const markup = renderMarkup(() =>
    createComponent(LocaleProvider, {
      locale,
      get children() {
        return createComponent(CodePage, { data });
      },
    }),
  );
  expect(markup).toContain(locale === "de" ? "Diese Datenbank wird am" : "This database will be deleted on");
  expect(markup).toContain(locale === "de" ? "Jetzt löschen" : "Delete now");
});

// 6b: "Next run" sits in a fixed 10.5rem column at 18 px; each word for a missing next run fits it whole (#66).
test("every word for a missing next run fits the situation's first column", () => {
  for (const locale of ["de", "en"]) {
    const t = codePageMessages.resolve([locale]).t;
    for (const word of [t.nextNone, t.nextUnknown, t.nextPaused]) expect(word.length).toBeLessThanOrEqual(14);
  }
});

// #65: Core names a recent result by kind only; the page reads each target with the reader's rights. A target the
// reader may open shows its name and link; one they may not keeps the kind-only sentence, without link or ID.
test("what it did for you names only the results the reader may read", async () => {
  const fixture = codePageFixture("overview");
  if (fixture.state.kind !== "ready" || !fixture.state.words?.activity) throw new Error("Expected ready fixture");
  const result = (id: string) => ({
    text: "Aufgabe angelegt",
    app: "Spaces",
    icon: "tabler:layout-kanban",
    state: "succeeded" as const,
    at: "2026-11-14T10:00:00.000Z",
    runId: "44444444-4444-4444-8444-444444444444",
    target: { ref: { type: "spaces.item", id }, text: "Aufgabe „{name}“ angelegt" },
  });
  const invoke: CodePageInvoke = async (invocation, schema) =>
    (invocation.input as { id: string }).id === "UxrUVC"
      ? {
          ok: true,
          data: capabilityResultSchema(schema).parse({
            data: { view: { title: "Lieferung Polsterei Weber", permission: "read" } },
            links: [{ rel: "open", href: "/app/spaces/GPzX93/UxrUVC" }],
          }),
        }
      : { ok: false, error: { code: "FORBIDDEN", message: "Hidden", status: 403 } };
  fixture.state.words.activity.recent = await nameRecentResults([result("UxrUVC"), result("HidN3x")], invoke, () => "item.read");
  const markup = renderMarkup(() =>
    createComponent(LocaleProvider, {
      locale: "de",
      get children() {
        return createComponent(CodePage, { data: fixture });
      },
    }),
  );
  // #80: only the name is the link, framed by the rest of Core's sentence as text.
  expect(markup).toContain('Aufgabe <a href="/app/spaces/GPzX93/UxrUVC">Lieferung Polsterei Weber</a> angelegt');
  expect(markup).not.toMatch(/<a [^>]*>Aufgabe/);
  const feed = markup.slice(markup.indexOf("cloud-code__feed"));
  expect(feed).toMatch(/<span class="cloud-code__feed-text">Aufgabe angelegt<\/span>/);
  expect(markup).not.toMatch(/HidN3x|\{name\}/);
});

// #65 at the live instance: the catalog answers only for apps the person may use. Read without the request's
// authority, every app with an entry rule (Spaces: no guests) came back empty, so no recent result had a reader.
test("the page reads the registry catalog with the person's authority", async () => {
  const user = buildProjectedUser({
    id: "11111111-1111-4111-8111-111111111111",
    provider: "local",
    profile: "user",
    effective_admin: false,
  });
  const authority: RequestAuthority = {
    actor: { kind: "user", user },
    accessSubject: { type: "user", userId: user.id },
    credentialKind: "session",
    scopes: [],
  };
  const catalog = spyOn(capabilityProvider, "getCapabilityCatalogApp").mockResolvedValue({ ok: true, data: null });
  try {
    const read = catalogCache("de", authority);
    await Promise.all([read("spaces"), read("spaces")]);
    expect(catalog.mock.calls).toEqual([["spaces", "de", authority]]);
  } finally {
    catalog.mockRestore();
  }
});

// #76: the actions under a decided or waiting version are the shared text actions, which carry the primary colour,
// never bare elements with a class nothing styles.
test("the approval's text actions are shared buttons, not bare links", () => {
  for (const state of ["new-version", "changes-requested", "needs-you"] as const) {
    const markup = renderMarkup(() =>
      createComponent(LocaleProvider, {
        locale: "de",
        get children() {
          return createComponent(CodePage, { data: codePageFixture(state) });
        },
      }),
    );
    expect({ state, bare: /class="link"/.test(markup) }).toEqual({ state, bare: false });
  }
  const markup = renderMarkup(() =>
    createComponent(LocaleProvider, {
      locale: "de",
      get children() {
        return createComponent(CodePage, { data: codePageFixture("changes-requested") });
      },
    }),
  );
  expect(markup).toMatch(/<a[^>]*class="[^"]*k2b-button[^"]*"[^>]*data-variant="link"[^>]*>[\s\S]*?Alles ansehen/);
});

// #80: a result links only its name, and only when Core's sentence frames the name exactly once.
test("a result's link covers only the name its sentence frames", async () => {
  const { linkedName } = await import("./CodeLiveStrip");
  const base = {
    text: "Aufgabe „Lieferavise heute prüfen“ angelegt",
    state: "succeeded" as const,
    at: "2026-11-15T11:00:03.946Z",
    runId: "af59ebe0-150d-4217-8028-19717d92aede",
    href: "/app/spaces/GPzX93?item=8GSn8B",
    target: { ref: { type: "spaces.item", id: "8GSn8B" }, text: "Aufgabe „{name}“ angelegt" },
  };
  // The link marks the name, so the one pair of quotation marks around it goes.
  expect(linkedName(base)).toEqual({
    before: "Aufgabe ",
    name: "Lieferavise heute prüfen",
    after: " angelegt",
    href: "/app/spaces/GPzX93?item=8GSn8B",
  });
  for (const [open, close] of [
    ["“", "”"],
    ['"', '"'],
    ["'", "'"],
  ])
    expect(
      linkedName({
        ...base,
        text: `Created task ${open}Lieferavise heute prüfen${close}`,
        target: { ...base.target, text: `Created task ${open}{name}${close}` },
      }),
    ).toMatchObject({ before: "Created task ", name: "Lieferavise heute prüfen", after: "" });
  // Without a pair right around the name nothing else is removed.
  expect(
    linkedName({ ...base, text: "„Aufgabe“ Lieferavise heute prüfen", target: { ...base.target, text: "„Aufgabe“ {name}" } }),
  ).toMatchObject({ before: "„Aufgabe“ ", name: "Lieferavise heute prüfen", after: "" });
  const { href: _href, ...unlinked } = base;
  expect(linkedName(unlinked)).toBeNull();
  expect(linkedName({ ...base, target: { ...base.target, text: "{name} und {name}" } })).toBeNull();
  expect(linkedName({ ...base, text: "Aufgabe angelegt" })).toBeNull();
});

// v12 picture 19: "What it may do" shows its place in grey, with the kind the registry gives its type, never a link.
test("a grant's place reads as its kind and name, from the page's targets", async () => {
  const { placeText } = await import("./CodeOverview");
  const target = (type: string, id: string, typeTitle: string | null, own = false) => ({
    target: { key: `${type}\u0000${id}`, ref: { type, id }, title: null, typeTitle, icon: null, own, href: null },
    operations: [],
    newOperations: [],
  });
  const state = {
    targets: [target("mail.mailbox", "VyhBnz", "Postfach", true), target("spaces.space", "GPzX93", "Space"), target("x.y", "z", null)],
  };
  // The owner's own row is known by its name; a named target by its reference.
  expect(placeText({}, "info@moebel-beispiel.de", state, "info@moebel-beispiel.de")).toBe("Postfach info@moebel-beispiel.de");
  expect(placeText({ target: { ref: { type: "spaces.space", id: "GPzX93" } } }, "Logistik", state, "info@moebel-beispiel.de")).toBe(
    "Space Logistik",
  );
  // A type without a kind, an unknown place, or a name that already starts with its kind stays as it is.
  expect(placeText({ target: { ref: { type: "x.y", id: "z" } } }, "Etwas", state, "info@")).toBe("Etwas");
  expect(placeText({}, "anderswo", state, "info@")).toBe("anderswo");
  expect(placeText({ target: { ref: { type: "spaces.space", id: "GPzX93" } } }, "Space Logistik", state, "info@")).toBe("Space Logistik");
  // The page renders it without a link.
  const markup = renderMarkup(() =>
    createComponent(LocaleProvider, {
      locale: "de",
      get children() {
        return createComponent(CodePage, { data: codePageFixture("overview") });
      },
    }),
  );
  const may = markup.slice(markup.indexOf("cloud-code__may"));
  expect(may.slice(0, may.indexOf("</ul>"))).not.toContain("<a ");
});

// `CodeDiff` comes from its own entry, `@k2b/ui/code-diff`, so islands that never show code leave it out; a direct
// `?tab=code` still renders the whole tab on the server, with the code region and its lines.
test("?tab=code renders the code tab on the server", () => {
  const markup = html("code");
  expect(markup).toContain('data-code-source-region="code-tab"');
  expect(markup).toContain('class="k2b-code-diff__body"');
  expect(markup).toMatch(/class="k2b-code-diff__line"/);
});

// Automations v5, 4.4: personal Code names its chat in "What it may do"; only the owner may choose another one.
describe("the chat of personal Code", () => {
  test("names the chat and offers the owner another one", () => {
    const page = text("personal");
    expect(page).toContain("In den Chat „Wochenbericht“ schreiben, Gustav antwortet");
    expect(page).toContain("KI · mit deinen Rechten, zählt auf dein Kontingent");
    expect(page).toContain("Anderen Chat wählen");
    expect(page).not.toContain("Chat wiederherstellen");
  });

  test.each(["de", "en"])("an unused archived binding leaves the page clear (%s)", (locale) => {
    for (const kind of ["page", "Chat app", "explicit Gustav chat"]) {
      const data = codePageFixture("personal-chat-missing", locale);
      if (data.state.kind !== "ready" || !data.state.words?.current) throw new Error("Expected personal fixture");
      const words = data.state.words.current;
      words.notices = { ...words.notices, items: words.notices.items.filter((notice) => notice.code !== "chat_missing") };
      words.mayDo = {
        ...words.mayDo,
        items:
          kind === "page"
            ? []
            : [
                {
                  text: kind,
                  ...(kind === "explicit Gustav chat" ? { target: { ref: { type: "core.ai.chat", id: "Other433" }, text: kind } } : {}),
                },
              ],
      };
      const page = visibleText(
        renderMarkup(() =>
          createComponent(LocaleProvider, {
            locale,
            get children() {
              return createComponent(CodePage, { data });
            },
          }),
        ),
        " ",
      );
      expect(page).not.toContain(locale === "de" ? "ist archiviert." : "is archived.");
      expect(page).not.toContain(locale === "de" ? "Eingeschaltet, Eingriff nötig" : "On, needs you");
      expect(page).not.toContain(locale === "de" ? "Chat wiederherstellen" : "Restore chat");
    }
  });

  test("a missing chat says so above everything and offers to choose or restore one", () => {
    const page = text("personal-chat-missing");
    expect(page).toContain("Der Chat „Wochenbericht“ ist archiviert.");
    expect(page).toContain("Die Automation schreibt erst wieder, wenn ein Chat ausgewählt oder dieser Chat wiederhergestellt ist.");
    expect(page).toContain("Chat wählen …");
    expect(page).toContain("Chat wiederherstellen");
    expect(page).toContain("In einen Chat schreiben, Gustav antwortet");
    expect(page.indexOf("Der Chat „Wochenbericht“ ist archiviert.")).toBeLessThan(page.indexOf("Was sie darf"));
    // It writes nothing until the person acts, so its state needs them, like a failed run (v5 a-code/chat-fehlt).
    expect(page).toContain("Eingeschaltet, Eingriff nötig");
    expect(text("personal")).not.toContain("Eingeschaltet, Eingriff nötig");
  });

  test("someone who does not own it learns who can choose a chat, without controls or the chat's name", () => {
    for (const state of ["personal", "personal-chat-missing"] as const) {
      const data = codePageFixture(state);
      if (data.state.kind !== "ready" || !data.state.chatBinding) throw new Error("Expected a bound personal fixture");
      data.state.chatBinding = {
        ...data.state.chatBinding,
        canChange: false,
        chat: state === "personal" ? { state: "hidden" } : { state: "unavailable", reason: "archived" },
      };
      const page = visibleText(
        renderMarkup(() =>
          createComponent(LocaleProvider, {
            locale: "de",
            get children() {
              return createComponent(CodePage, { data });
            },
          }),
        ),
        " ",
      );
      expect(page).not.toContain("Anderen Chat wählen");
      expect(page).not.toContain("Chat wählen …");
      expect(page).not.toContain("Chat wiederherstellen");
      if (state === "personal-chat-missing") {
        expect(page).toContain("Der Chat dieser Automation fehlt.");
        expect(page).toContain("Nur die Person, der die Automation gehört, kann einen Chat wählen.");
      }
    }
  });
});

// `chat_unbound` needs a way out: personal Code that writes to its chat but has none offers its owner to choose one,
// in the notice and under the chat row, through the same dialog and action at revision 0.
test("personal Code without a chat offers its owner to choose one", () => {
  const unbound = (canChange: boolean) => {
    const data = codePageFixture("personal-chat-missing");
    if (data.state.kind !== "ready" || !data.state.chatBinding) throw new Error("Expected a bound personal fixture");
    data.state.chatBinding = { ...data.state.chatBinding, revision: 0, canChange, chat: null };
    return visibleText(
      renderMarkup(() =>
        createComponent(LocaleProvider, {
          locale: "de",
          get children() {
            return createComponent(CodePage, { data });
          },
        }),
      ),
      " ",
    );
  };
  const owner = unbound(true);
  expect(owner).toContain("Diese Automation hat noch keinen Chat.");
  expect(owner).toContain("Die Automation schreibt erst wieder, wenn ein Chat ausgewählt ist.");
  expect(owner).toContain("Eingeschaltet, Eingriff nötig");
  // Once in the notice, once under the chat row of "What it may do"; nothing to restore.
  expect(owner.split("Chat wählen …").length - 1).toBe(2);
  expect(owner).not.toContain("Anderen Chat wählen");
  expect(owner).not.toContain("Chat wiederherstellen");
  expect(owner.indexOf("Diese Automation hat noch keinen Chat.")).toBeLessThan(owner.indexOf("Was sie darf"));
  const other = unbound(false);
  expect(other).toContain("Diese Automation hat noch keinen Chat.");
  expect(other).toContain("Nur die Person, der die Automation gehört, kann einen Chat wählen.");
  expect(other).not.toContain("Chat wählen …");
  // Someone who cannot choose a chat is not needed for it.
  expect(other).not.toContain("Eingeschaltet, Eingriff nötig");
  // Personal Code that never writes to a chat shows no notice at all.
  const quiet = codePageFixture("personal-chat-missing");
  if (quiet.state.kind !== "ready" || !quiet.state.chatBinding || !quiet.state.words?.current) throw new Error("Expected fixture");
  quiet.state.chatBinding = { ...quiet.state.chatBinding, revision: 0, chat: null };
  quiet.state.words.current.notices = {
    ...quiet.state.words.current.notices,
    items: quiet.state.words.current.notices.items.filter((notice) => notice.code !== "chat_missing"),
  };
  quiet.state.words.current.mayDo = {
    ...quiet.state.words.current.mayDo,
    items: quiet.state.words.current.mayDo.items.filter((row) => row.target?.ref.type !== "core.ai.chat"),
  };
  const page = visibleText(
    renderMarkup(() =>
      createComponent(LocaleProvider, {
        locale: "de",
        get children() {
          return createComponent(CodePage, { data: quiet });
        },
      }),
    ),
    " ",
  );
  expect(page).not.toContain("Diese Automation hat noch keinen Chat.");
  expect(page).not.toContain("Chat wählen …");
});

// The chat row never goes quiet: when Core cannot say which chat it is, the row says so with a way to read it again.
test("a chat binding that could not be read says so at the chat row, without a notice", () => {
  const data = codePageFixture("personal");
  if (data.state.kind !== "ready") throw new Error("Expected a ready fixture");
  data.state.chatBinding = null;
  const page = visibleText(
    renderMarkup(() =>
      createComponent(LocaleProvider, {
        locale: "de",
        get children() {
          return createComponent(CodePage, { data });
        },
      }),
    ),
    " ",
  );
  expect(page).toContain("In welchen Chat sie schreibt, konnte nicht geladen werden.");
  expect(page).toContain("Erneut versuchen");
  expect(page).not.toContain("Anderen Chat wählen");
  expect(page).not.toContain("Eingeschaltet, Eingriff nötig");
});

// Rundgang 6, Fable 8: a new week without counted effects says so where the two numbers stand, above the latest results.
test("a week without counted effects says so in place of the numbers", () => {
  const data = codePageFixture("week-start");
  const page = renderedText(
    renderMarkup(() =>
      createComponent(LocaleProvider, {
        locale: "de",
        get children() {
          return createComponent(CodePage, { data });
        },
      }),
    ),
    " ",
  );
  expect(page).toContain("Diese Woche noch nichts gezählt. Darunter stehen die letzten Ergebnisse.");
  expect(page).toContain("Lieferung Polsterei Weber");
  expect(page.indexOf("Diese Woche noch nichts gezählt.")).toBeLessThan(page.indexOf("Lieferung Polsterei Weber"));
});

test.each(["de", "en"])("personal readers see the owner's resources and neutral page triggers (%s)", (locale) => {
  const render = (data: CodePageData) =>
    visibleText(
      renderMarkup(() =>
        createComponent(LocaleProvider, {
          locale,
          get children() {
            return createComponent(CodePage, { data });
          },
        }),
      ),
    );
  for (const state of ["reader", "reader-page", "reader-waiting", "paused-reader"] as const) {
    const page = render(headActionFixture(state, locale));
    expect(page).not.toMatch(/deine Postfächer|dein Kontingent|Deine Seiten|your mailboxes|your quota|your allowance/);
    if (state !== "reader-waiting") {
      expect(page).toContain(locale === "de" ? "Lenas Postfächer" : "Lena’s mailboxes");
      expect(page).toContain(locale === "de" ? "zählt auf Lenas Kontingent" : "counts against Lena’s quota");
    }
    if (state === "reader-page" || state === "paused-reader")
      expect(page).toContain(locale === "de" ? "Die Seiten laufen, wenn jemand sie öffnet." : "The pages run when someone opens them.");
  }
  // The real shared read model supplies this note already localized for the viewer; rendering preserves it.
  const data = codePageFixture("personal", locale, "Lena");
  if (data.state.kind !== "ready") throw new Error("Expected personal fixture");
  data.state.permission = "reader";
  if (data.state.chatBinding) data.state.chatBinding.canChange = false;
  const page = render(data);
  expect(page).toContain(
    locale === "de" ? "KI · mit Lenas Rechten, zählt auf Lenas Kontingent" : "AI · with Lena’s rights, counts toward Lena’s allowance",
  );
  expect(page).not.toMatch(/deine Postfächer|dein Kontingent|your mailboxes|your quota|your allowance/);
});

test("last and next starts share the request's timezone, including a DST change", () => {
  for (const [timeZone, last, next] of [
    ["Europe/Berlin", "Mo, 19.10., 08:00", "Mo, 16.11., 08:00"],
    ["America/New_York", "Mo, 19.10., 02:00", "Mo, 16.11., 02:00"],
  ] as const) {
    const data = headActionFixture("schedule");
    if (data.state.kind !== "ready" || !data.state.runs) throw new Error("Expected schedule fixture with run history");
    data.dates.timeZone = timeZone;
    const run = { ...data.state.runs.items[0]!, createdAt: "2026-10-19T06:00:00.000Z" };
    data.state.runs.items = [run];
    data.state.automations![0]!.lastRun = run;
    const markup = renderMarkup(() =>
      createComponent(LocaleProvider, {
        locale: "de",
        get children() {
          return createComponent(CodePage, { data });
        },
      }),
    );
    let trail = "";
    new HTMLRewriter()
      .on(".cloud-code__when .cloud-code__row-trail", {
        text(chunk) {
          trail += chunk.text;
        },
      })
      .transform(markup);
    expect(trail).toContain(last);
    expect(trail).toContain(next);
  }
});

// P5 Rundgang m02/m04: a grant on the whole app named its place after the app ("Spaces · Spaces").
test("a grant on the whole app names the app once", () => {
  const data = codePageFixture("overview", "de");
  if (data.state.kind !== "ready" || !data.state.words?.current) throw new Error("ready fixture expected");
  data.state.words.current.mayDo.items.push({ text: "Aufgaben auflisten · Spaces", app: "Spaces", icon: "tabler:layout-kanban" });
  const page = visibleText(
    renderMarkup(() =>
      createComponent(LocaleProvider, {
        locale: "de",
        get children() {
          return createComponent(CodePage, { data });
        },
      }),
    ),
  );
  expect(page).toContain("Aufgaben auflisten Spaces");
  expect(page).not.toContain("Spaces · Spaces");
  expect(page).toContain("Aufgaben anlegen Spaces · Space Logistik");
});

// P5 Rundgang l01/l02/m02: "Letzte 1 Läufe · heute 1" – one run reads singular, and a count is never said twice.
test("the run strip caption counts in the singular and never repeats its number", () => {
  const de = codePageMessages.resolve(["de"]).t;
  const en = codePageMessages.resolve(["en"]).t;
  expect(de.stripCaption({ count: 1, today: 1, failed: 0 })).toBe("Letzter Lauf · heute");
  expect(de.stripCaption({ count: 1, today: 1, failed: 1 })).toBe("Letzter Lauf · heute, fehlgeschlagen");
  expect(de.stripCaption({ count: 1, today: 0, failed: 0 })).toBe("Letzter Lauf");
  expect(de.stripCaption({ count: 2, today: 2, failed: 0 })).toBe("Letzte 2 Läufe · alle heute");
  expect(de.stripCaption({ count: 30, today: 9, failed: 1 })).toBe("Letzte 30 Läufe · heute 9, davon 1 fehlgeschlagen");
  expect(de.stripCaption({ count: 8, today: 0, failed: 0 })).toBe("Letzte 8 Läufe");
  expect(de.stripPausedCaption({ count: 1 })).toBe("Letzter Lauf vor der Pause");
  expect(de.stripLabel({ count: 1, failed: 0 })).toBe("Letzter Lauf");
  expect(en.stripCaption({ count: 1, today: 1, failed: 0 })).toBe("Last run · today");
  expect(en.stripCaption({ count: 30, today: 30, failed: 1 })).toBe("Last 30 runs · all today, 1 failed");
  expect(en.stripLabel({ count: 1, failed: 1 })).toBe("Last run, failed");
});

for (const locale of ["en", "de"])
  test(`${locale}: revoked approval offers a new version instead of resume`, () => {
    const data = codePageFixture("paused", locale);
    if (data.state.kind !== "ready") throw new Error("Expected ready fixture");
    data.state.code.pauseReason = "revoked";
    data.state.active!.status = "revoked";
    const page = visibleText(
      renderMarkup(() =>
        createComponent(LocaleProvider, {
          locale,
          get children() {
            return createComponent(CodePage, { data });
          },
        }),
      ),
    );
    expect(page).toContain(locale === "en" ? "Approval revoked" : "Freigabe widerrufen");
    expect(page).toContain(locale === "en" ? "Submit a new version" : "Neue Version einreichen");
    expect(page).not.toContain(locale === "en" ? "Resume" : "Fortsetzen");
  });

for (const locale of ["en", "de"])
  for (const hasEditor of [true, false])
    test(`${locale}: revoked Code prioritizes its approved replacement (editor ${hasEditor})`, () => {
      const data = codePageFixture("new-version", locale);
      if (data.state.kind !== "ready" || !data.state.waiting) throw new Error("Expected replacement fixture");
      data.state.code.state = "paused";
      data.state.code.pauseReason = "revoked";
      data.state.active!.status = "revoked";
      data.state.waiting.status = "approved";
      if (!hasEditor) data.editor = null;
      const markup = renderMarkup(() =>
        createComponent(LocaleProvider, {
          locale,
          get children() {
            return createComponent(CodePage, { data });
          },
        }),
      );
      const head = markup.split('<div class="cloud-code__head-actions">')[1]!.split("</header>")[0]!;
      const primary = head.match(/<button\b(?=[^>]*data-variant="primary")[^>]*>[\s\S]*?<\/button>/g) ?? [];
      expect(primary).toHaveLength(1);
      expect(visibleText(primary[0]!)).toContain(locale === "en" ? "Switch on version 5" : "Version 5 einschalten");
      expect(visibleText(head)).not.toContain(locale === "en" ? "Submit a new version" : "Neue Version einreichen");
      expect(visibleText(head)).not.toContain(locale === "en" ? "Resume" : "Fortsetzen");
    });
