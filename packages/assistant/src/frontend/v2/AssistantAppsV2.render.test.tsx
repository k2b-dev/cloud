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
});
