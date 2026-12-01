import { afterAll, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../../../ui/test/ssr-test-plugin";

// My apps & automations on v2 (screen brief 1, recipe "overview") in every state, from the fixtures v1's test uses.

const root = mkdtempSync(join(tmpdir(), "assistant-apps-v2-render-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

const fixtures = await import("../code-overview.fixture");
beforeAll(() => setSystemTime(new Date(fixtures.FIXTURE_NOW)));
afterAll(() => {
  setSystemTime();
  rmSync(root, { recursive: true, force: true });
});
const [{ default: AppsV2 }, { LocaleProvider }] = await Promise.all([import("./AssistantAppsV2"), import("@k2b/ui")]);

type Locale = "de" | "en";
const apps = (state: import("../code-overview.fixture").AppsState, locale: Locale = "de", pauseReason?: string | null) => {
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
        return createComponent(AppsV2, {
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

describe("My apps & automations on v2", () => {
  test.each([
    ["manual", "Automationen pausiert", "Automations paused"],
    ["policy_changed", "Pausiert: Richtlinie", "Paused: policy"],
    ["revoked", "Freigabe widerrufen", "Approval revoked"],
    [null, "Pausiert", "Paused"],
  ] as const)("the overview names a %s pause by its reason in both languages", (reason, de, en) => {
    expect(visible(apps("normal", "de", reason))).toContain(de);
    expect(visible(apps("normal", "en", reason))).toContain(en);
  });
  test("one statement of today's runs, the day line, then one table row per app in the server's order", () => {
    const html = apps("normal");
    const text = visible(html);
    // The hero (mockup screen 2): today's runs as its figure, the number of apps below it.
    expect(html).toContain('class="ga-statement"');
    expect(text).toContain("15 Läufe heute, 4 Apps");
    // The day line as the hero's picture, with every run opening that run.
    expect(text).toContain("9 Läufe erfolgreich, 1 fehlgeschlagen, 4 geplante Starts, 1 läuft gerade");
    expect(count(html, "?tab=runs&amp;run=")).toBe(11);
    // The table: one row per app, each opening its Code, in the server's order.
    expect(html).toContain('class="ga-tbl"');
    const order = [">Wochenbericht Vertrieb<", ">Rückfragen sammeln<", ">Stoffpreise prüfen<", ">Angebote nachfassen<"].map((part) =>
      html.indexOf(part),
    );
    expect(order.every((position) => position >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(count(html, 'href="/app/assistant/code/c_')).toBeGreaterThanOrEqual(4);
    // State as the mockup says it: a badge only where it needs the person, a dot and its word otherwise.
    expect(html).toMatch(/class="ga-badge"[^>]*>[\s\S]*?Letzter Lauf fehlgeschlagen/);
    expect(html).toMatch(/class="ga-badge"[^>]*>[\s\S]*?Pausiert/);
    expect(html).not.toMatch(/class="ga-badge"[^>]*>(?:(?!<\/span>)[\s\S])*Eingeschaltet/);
    // One meaning per column: the schedule, what happened last, the next run (else "–").
    for (const part of ["Montags um 07:00", "Preisliste von stoffe-nord.example nicht erreichbar", "Mo, 16.11."])
      expect(text).toContain(part);
    expect(text).not.toContain("nächster Lauf");
    expect(text).toContain("–");
    // B rule 1: the exceptions stand beside the hero, each with the first one it names; the create action beside them.
    // "Im Chat erstellen" stands in the page's head (AssistantPageFrame), not in the status row.
    for (const part of ["1 braucht dich", "1 läuft", "1 pausiert"]) expect(text).toContain(part);
    // Explanations belong to the empty state, not to every day.
    expect(text).not.toContain("Dein Code läuft als du");
  });

  test("each app's name leads with Gustav's mark, its symbol from what starts the Code", () => {
    const html = apps("normal");
    expect(html).toMatch(/class="ga-mark"[^>]*><i class="ti ti-clock"/);
    // Its last runs stand beside it, in words for assistive technology.
    expect(html).toContain('class="ga-ticks"');
    expect(visible(html)).not.toContain("Letzte 14 Tage");
  });

  test("English names the same parts", () => {
    const text = visible(apps("normal", "en"));
    for (const part of ["15 runs today", "1 needs you", "1 running"]) expect(text).toContain(part);
  });

  test("the exceptions beside the hero are the filters: pressing one shows only those apps", () => {
    const html = apps("lang");
    expect(html).toMatch(/aria-pressed="false"[^>]*>[\s\S]*?brauchen dich/);
    expect(html).toMatch(/aria-pressed="false"[^>]*>[\s\S]*?pausiert/);
  });

  test("empty says so without a table and offers to create in the chat, once", () => {
    const html = apps("leer");
    expect(html).toContain('data-k2-part="Empty"');
    // HEAD RULE: no head holds it; the empty state's action is the one way, beside no other.
    expect(visible(html).split("Im Chat erstellen").length - 1).toBe(1);
    // The empty state explains what Code is here.
    expect(visible(html)).toContain("Dein Code läuft als du, mit deinen Rechten und nicht mehr.");
    expect(html).not.toContain('class="ga-tbl"');
  });

  test("loading says so without a statement that is not true yet", () => {
    const html = apps("laedt");
    expect(visible(html)).toContain("Apps werden geladen");
    expect(html).not.toContain('class="ga-statement"');
  });

  test("an error says the automations stay as they are and offers to try again", () => {
    const html = apps("fehler");
    expect(html).toContain('data-k2-part="Failed"');
    expect(visible(html)).toContain("Das Laden ändert nichts an ihnen.");
  });
});
