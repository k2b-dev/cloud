import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { renderedText, withoutComments } from "../../../../../../scripts/fixtures/rendered-markup";
import type { CodePageData } from "../data";
import { codeRunsFixture, RUNS_HREF } from "./runs.fixture";

const root = mkdtempSync(resolve(tmpdir(), "cloud-code-runs-render-"));
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { registerSsrTestPlugin } = await import("../../../../../ui/test/ssr-test-plugin");
registerSsrTestPlugin({ dev: true, rootDir: root });

const { default: CodeProject, codeProjectPane } = await import("./CodeProject");
const { LocaleProvider } = await import("@k2b/ui");
// `parts` and the page fixture bring JSX: they load after the plugin, as the page does.
const { relativeDay } = await import("./parts");
const { codePageFixture } = await import("../code-page.fixture");

const html = (data: CodePageData) =>
  withoutComments(
    renderToString(() =>
      createComponent(LocaleProvider, {
        locale: "de",
        get children() {
          return createComponent(CodeProject, { data });
        },
      }),
    ),
  );
const words = (markup: string) => renderedText(markup, " ").replace(/\s+/g, " ").trim();
/** The markup after the opening tag that holds `from`, up to `to` (or the end). */
const part = (markup: string, from: string, to?: string) => {
  const start = markup.indexOf(from);
  if (start < 0) throw new Error(`Missing ${from}`);
  const end = to ? markup.indexOf(to, start + from.length) : -1;
  return markup.slice(markup.indexOf(">", start) + 1, end < 0 ? undefined : end);
};
/** The list's rows in order: a day's head as "# label count", a run as its visible words. */
const rows = (markup: string) =>
  [...part(markup, 'class="cp-rtable"', "</table>").matchAll(/<td class="cp-dh"[^>]*>(.*?)<\/td>|<a class="cp-rr"[^>]*>(.*?)<\/a>/g)].map(
    (match) => (match[1] !== undefined ? `# ${words(match[1])}` : words(match[2]!)),
  );
const runs = (data: CodePageData) => (data.state.kind === "ready" ? (data.state.runs?.items ?? []) : []);
/** The runs the server draws: those that fill the list's first view (`VIRTUAL_FIRST_VIEW_PX`); a spacer holds the rest. */
const drawnRuns = (list: string[]) => list.filter((row) => !row.startsWith("#"));

describe("the v2 runs tab (mockup v4)", () => {
  test("lists a month by day, Heute and Gestern first, each run as one 32 px row with its reason when it failed", () => {
    const data = codeRunsFixture("usual");
    const markup = html(data);
    const list = rows(markup);
    expect(list[0]).toMatch(/^# Heute \d+$/);
    expect(list[1]).toBe("08:00 Offene Angebote prüfen Zeitplan 4,2 s Ein Aufruf wurde abgelehnt.");
    expect(list.find((row) => row.startsWith("# Gestern"))).toMatch(/^# Gestern \d+$/);
    expect(list).toContain("08:00 Offene Angebote prüfen Zeitplan 1 min 0 s Zeitlimit erreicht");
    // The runs of the first view are in the server's markup, each under the head of its day; the window draws the rest.
    expect(drawnRuns(list).length).toBeGreaterThan(20);
    expect(drawnRuns(list).length).toBeLessThanOrEqual(runs(data).length);
    expect(list.filter((row) => row.startsWith("#")).every((row) => /^# \S+( \S+)? \d+$/.test(row))).toBe(true);
    // One link per row with the run's whole sentence; the chosen run is marked.
    const today = runs(data)[0]!;
    expect(markup).toContain(`href="${RUNS_HREF}?tab=runs&amp;run=${today.id}" aria-current="true"`);
    expect(markup).toContain('aria-label="Offene Angebote prüfen, Heute 08:00, Fehlgeschlagen, Ein Aufruf wurde abgelehnt., 4,2 s"');
    // A page that holds every run counts both views; no "more" row and no unknown total.
    expect(words(part(markup, 'class="cp-seg"', "</nav>"))).toBe(
      `Alle ${runs(data).length} Fehler ${runs(data).filter((run) => run.state === "failed" || run.state === "cancelled").length}`,
    );
    expect(markup).toContain('aria-label="Läufe zeigen"');
    expect(markup).not.toContain("aria-rowcount");
    expect(markup).not.toContain("Ältere Läufe laden");
  });

  test("opens the newest run on the right: automation, state, trigger, calls from the run's start and the log", () => {
    const markup = html(codeRunsFixture("usual", { run: "failed" }));
    const detail = part(markup, 'class="cp-rdet"');
    expect(detail).toContain('<h2 id="cp-run-title">Offene Angebote prüfen</h2>');
    expect(words(part(detail, 'class="cp-dfacts"', "</p>"))).toBe(
      "Fehlgeschlagen Heute, 08:00 Zeitplan: täglich um 8:00 Dauer 4,2 s Version 6",
    );
    // The reason, then what the refusal notice says may happen: for a service account, its handle for the target's editor.
    expect(words(part(detail, 'class="cp-what"', "</p>"))).toBe(
      "Kein Zugriff mehr auf das Postfach Vertrieb. Wer das Ziel verwaltet, fügt das Dienstkonto im Rechte-Editor des Ziels mit der Kennung code-7k2q9m4xwt hinzu. Der nächste Lauf versucht es erneut.",
    );
    expect(detail).toContain('<span class="cp-hn">');
    const calls = [...detail.matchAll(/<div class="cp-call">(.*?)<\/div>/g)].map((match) => words(match[1]!));
    expect(calls).toEqual([
      "+1,12 s Zeilen lesen · Grids · Vertrieb › Angebote 14 Zeilen",
      "+3,77 s Entwurf anlegen · Mail · Vertrieb Abgelehnt: kein Zugriff",
    ]);
    expect(words(detail)).toContain("Aufrufe 2");
    expect(words(detail)).toContain("Log 08:00:00.104 Lauf gestartet · Zeitplan");
    expect(detail).toMatch(/<div data-tone="bad"><span class="cp-tm">08:00:03\.871<\/span><span>Entwurf für Bad Oswald: abgelehnt/);
  });

  test("personal Code: after a refused call, whoever manages the target can give the right to you", () => {
    const data = codeRunsFixture("usual", { run: "failed" });
    const markup = html({ ...data, owner: codePageFixture("personal").owner });
    expect(words(part(markup, 'class="cp-what"', "</p>"))).toBe(
      "Kein Zugriff mehr auf das Postfach Vertrieb. Wer das Ziel verwaltet, kann diesem Konto die Berechtigung erteilen. Der nächste Lauf versucht es erneut.",
    );
  });

  test("a call into the chat of a shared agent names the rule, and nobody who could give a right", () => {
    const data = codeRunsFixture("usual", { run: "failed" });
    if (data.state.kind !== "ready" || !data.state.run?.refusal || !data.state.words) throw new Error("Expected a refused run");
    const { run } = data.state.run;
    const reason = "Ein Aufruf wurde abgelehnt.";
    const detail = html({
      ...data,
      owner: codePageFixture("personal").owner,
      state: {
        ...data.state,
        run: { ...data.state.run, refusal: { ...data.state.run.refusal, kind: "chat_of_shared_agent" } },
        words: { ...data.state.words, runs: { [run.id]: { ...data.state.words.runs[run.id]!, reason } } },
      },
    });
    expect(words(part(detail, 'class="cp-what"', "</p>"))).toBe(
      `${reason} Code schreibt nur in Chats von Agenten, die dir allein gehören. Dieser Chat gehört zu einem geteilten Agenten. Ändere den Code so, dass er in einen Chat eines deiner eigenen Agenten schreibt.`,
    );
  });

  test("names the time limit as v4 does", () => {
    const markup = html(codeRunsFixture("usual", { run: "time-limit" }));
    expect(words(part(markup, 'class="cp-what"', "</p>"))).toBe("Zeitlimit erreicht: Ein Lauf darf höchstens 60 s dauern.");
    expect(words(part(markup, 'class="cp-dfacts"', "</p>"))).toContain("Dauer 1 min 0 s");
  });

  test("a huge history: the first page of 50 runs, an unknown total and the way to the next page", () => {
    const data = codeRunsFixture("huge");
    const markup = html(data);
    expect(runs(data)).toHaveLength(50);
    expect(drawnRuns(rows(markup)).length).toBeGreaterThan(20);
    expect(drawnRuns(rows(markup)).length).toBeLessThan(50);
    expect(markup).toContain('aria-rowcount="-1"');
    expect(markup).toContain("Ältere Läufe laden");
    // Without every run loaded the filter shows no numbers.
    expect(words(part(markup, 'class="cp-seg"', "</nav>"))).toBe("Alle Fehler");
    expect(rows(markup)[0]).toMatch(/^# Heute \d+$/);
  });

  test("a filter that matches none of the first page says so and keeps the way to older runs", () => {
    const data = codeRunsFixture("quiet", { filter: "failed" });
    expect(runs(data).some((run) => run.state === "failed" || run.state === "cancelled")).toBe(false);
    const markup = html(data);
    expect(rows(markup)).toEqual([]);
    expect(markup).toContain('aria-rowcount="-1"');
    expect(words(part(markup, 'class="cp-rmore"', "</td>"))).toBe("Keine Fehler in den geladenen Läufen. Ältere Läufe laden");
    expect(markup).toContain('class="cp-rmore" data-empty=""');
    expect(markup).not.toContain("Kein Lauf in dieser Ansicht.");
    const automation = html(codeRunsFixture("quiet", { automation: "unbekannt" }));
    expect(words(part(automation, 'class="cp-rmore"', "</td>"))).toBe(
      "Keine Läufe von unbekannt in den geladenen Läufen. Ältere Läufe laden",
    );
  });

  test("Heute and Gestern are calendar days in the page's zone, also on the days the clock changes", () => {
    const berlin = "Europe/Berlin";
    // Mo 30.03.2026 00:30 CEST, after the 23-hour Sunday: 24 hours earlier is still Saturday.
    expect(relativeDay("2026-03-29T10:00:00.000Z", "2026-03-29T22:30:00.000Z", berlin)).toBe("yesterday");
    expect(relativeDay("2026-03-28T20:00:00.000Z", "2026-03-29T22:30:00.000Z", berlin)).toBeNull();
    // So 25.10.2026 23:30 CET, the 25-hour day: 24 hours earlier is still that Sunday.
    expect(relativeDay("2026-10-24T10:00:00.000Z", "2026-10-25T22:30:00.000Z", berlin)).toBe("yesterday");
    expect(relativeDay("2026-10-24T22:30:00.000Z", "2026-10-25T22:30:00.000Z", berlin)).toBe("today");
    // The list's heads and the run's facts read the same days.
    for (const [now, at, head] of [
      ["2026-03-29T22:30:00.000Z", "2026-03-29T10:00:00.000Z", "Gestern"],
      ["2026-10-25T22:30:00.000Z", "2026-10-24T10:00:00.000Z", "Gestern"],
    ] as const) {
      const data = codeRunsFixture("usual");
      if (data.state.kind !== "ready" || !data.state.run) throw new Error("Expected a ready fixture with a run");
      const run = { ...runs(data)[0]!, createdAt: at, startedAt: at, endedAt: at };
      const markup = html({
        ...data,
        dates: { ...data.dates, now, timeZone: berlin },
        state: { ...data.state, runs: { items: [run], nextCursor: null }, run: { ...data.state.run, run } },
      });
      expect(rows(markup)[0]).toBe(`# ${head} 1`);
      expect(words(part(markup, 'class="cp-dfacts"', "</p>"))).toContain(`${head}, `);
    }
  });

  test("a live run says läuft in its duration's place and has no reason line", () => {
    const markup = html(codeRunsFixture("live"));
    const list = rows(markup);
    expect(list[1]).toBe("10:29 Offene Angebote Seite läuft");
    expect(markup).toContain('<span class="cp-d" data-tone="run">läuft</span>');
    expect(words(part(markup, 'class="cp-dfacts"', "</p>"))).toMatch(/^Läuft seit 10:29 Heute, 10:29 Seite/);
    expect(words(part(markup, 'class="cp-what"', "</p>"))).toBe("Läuft gerade. Aufrufe und Log erscheinen hier, sobald sie passieren.");
  });

  test("filters: Fehler lists only failures; one automation shows as a chip with a way back, without + Filter", () => {
    const failed = html(codeRunsFixture("usual", { filter: "failed" }));
    expect(failed).toContain(`href="${RUNS_HREF}?tab=runs&amp;filter=failed" aria-current="true"`);
    expect(rows(failed).filter((row) => !row.startsWith("#"))).toEqual([
      "08:00 Offene Angebote prüfen Zeitplan 4,2 s Ein Aufruf wurde abgelehnt.",
      "08:00 Offene Angebote prüfen Zeitplan 1 min 0 s Zeitlimit erreicht",
    ]);
    const all = html(codeRunsFixture("usual"));
    expect(words(part(all, 'class="cp-lhead"', 'class="cp-rscroll"'))).toContain("Filter");

    const one = html(codeRunsFixture("usual", { automation: "offeneAngebotePruefen" }));
    const bar = part(one, 'class="cp-rfbar"', 'class="cp-rscroll"');
    expect(words(bar)).toBe("Automation: Offene Angebote prüfen Filter entfernen Zurücksetzen");
    expect(bar).toContain(`href="${RUNS_HREF}?tab=runs" data-k2-tip="Filter entfernen"`);
    expect(words(part(one, 'class="cp-lhead"', 'class="cp-rfbar"'))).not.toContain("Filter");
    expect(
      rows(one)
        .filter((row) => !row.startsWith("#"))
        .every((row) => row.includes("Offene Angebote prüfen")),
    ).toBe(true);
    // The filter links keep the automation.
    expect(one).toContain(`href="${RUNS_HREF}?tab=runs&amp;filter=failed&amp;automation=offeneAngebotePruefen"`);
  });

  test("a run opened by link is the phone's second screen, with the way back to the runs", () => {
    const markup = html(codeRunsFixture("usual", { run: "failed", step: true }));
    expect(markup).toMatch(/<div class="cp" data-tab="runs" data-step="run"/);
    // The way back is the host pane's (`codeProjectPane`), which the shell shows in its bar; the view draws none.
    expect(markup).not.toContain("cp-back");
    const code = { label: "Code", href: "/app/assistant?code=1" };
    expect(codeProjectPane(codeRunsFixture("usual", { run: "failed", step: true }), code, "de")).toEqual({
      detail: true,
      back: { label: "Läufe", href: `${RUNS_HREF}?tab=runs` },
    });
    expect(
      codeProjectPane(codeRunsFixture("usual", { step: true, filter: "failed", automation: "offeneAngebotePruefen" }), code, "en"),
    ).toEqual({
      detail: true,
      back: { label: "Runs", href: `${RUNS_HREF}?tab=runs&filter=failed&automation=offeneAngebotePruefen` },
    });
    // The list, and a run chosen on a wide screen without opening it by its address, keep the host's way back.
    expect(codeProjectPane(codeRunsFixture("usual"), code, "de")).toEqual({ back: code });
  });

  test("worst case: long names and every failure kind keep one row per run", () => {
    const data = codeRunsFixture("worst");
    const list = rows(html(data));
    expect(drawnRuns(list).length).toBeGreaterThan(10);
    expect(list.some((row) => row.includes("Runner-Verbindung verloren"))).toBe(true);
    expect(list.some((row) => row.includes("Offene Angebote prüfen, für jede Nachfrage"))).toBe(true);
  });
});
