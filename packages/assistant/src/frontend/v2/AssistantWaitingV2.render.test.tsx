import { afterAll, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../../../ui/test/ssr-test-plugin";

// "Wartet auf dich" on v2 as the server sends it, in every state of the fixtures, in German and English. These cases
// held the v1 view until it went; v2 shows the same state (`createWaitingPage`).

const root = mkdtempSync(join(tmpdir(), "assistant-waiting-v2-render-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

const fixtures = await import("../code-overview.fixture");
beforeAll(() => setSystemTime(new Date(fixtures.FIXTURE_NOW)));
afterAll(() => {
  setSystemTime();
  rmSync(root, { recursive: true, force: true });
});
const [{ default: Waiting }, { LocaleProvider }] = await Promise.all([import("./AssistantWaitingV2"), import("@k2b/ui")]);

type Locale = "de" | "en";
type Props = Parameters<typeof Waiting>[0];
const render = (locale: Locale, props: Omit<Props, "total">) =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale,
      get children() {
        return createComponent(Waiting, {
          ...props,
          total: () => (props.initial?.count ?? 0) + props.questions().length + (props.initialAutomations?.length ?? 0),
        });
      },
    }),
  );
const waiting = (state: import("../code-overview.fixture").WaitingState, locale: Locale = "de") =>
  render(locale, fixtures.waitingFixture(state));
const visible = (html: string) =>
  html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
const count = (html: string, needle: string) => html.split(needle).length - 1;
const STATES = ["normal", "leer", "laedt", "fehler", "lang", "automation"] as const;

describe("Waiting for you on v2", () => {
  test("normal lists the shared approval cards and the versions from the row's own list, never Code of places", () => {
    const html = waiting("normal");
    const text = visible(html);
    for (const part of ["Angebot an Jana Probe", "Version 2 einschalten", "in Lieferungen eintragen", "Ansehen"])
      expect(text).toContain(part);
    // The shared approval card, not a copy of it.
    expect(count(html, 'class="cloud-approval"')).toBe(2);
    expect(text).not.toContain("du verwaltest");
    expect(visible(waiting("normal", "en"))).toContain("None of it happens before you agree.");
  });

  test("an approval from an automation names it and its chat; the automation that needs a chat follows the approvals with its way out", () => {
    const html = waiting("automation");
    const text = visible(html);
    expect(text).toContain("Aus Code „Morgenbriefing“ · im Chat „Morgenbriefing“ ·");
    expect(html).toContain('<a href="/app/assistant/code/c_brief1">Aus Code „Morgenbriefing“</a>');
    expect(html).toContain('<a href="/app/assistant?conversation=Brief1">im Chat „Morgenbriefing“</a>');
    // The server renders the section with the page, after the approvals, so nothing appears later and moves.
    for (const part of ["Morgenbriefing braucht einen Chat", "Sie schreibt nichts, bis du einen Chat wählst.", "Chat wählen …"])
      expect(text).toContain(part);
    expect(html.indexOf("Morgenbriefing braucht einen Chat")).toBeGreaterThan(html.indexOf('class="cloud-approval"'));
    expect(visible(waiting("automation", "en"))).toContain("From Code “Morgenbriefing” · in the chat “Morgenbriefing”");
    // Nothing else waits: the page is not empty while an automation needs the person.
    const only = visible(
      render("de", { ...fixtures.waitingFixture("automation"), initial: { items: [], nextCursor: null, count: 0, elsewhere: 0 } }),
    );
    expect(only).toContain("Morgenbriefing braucht einen Chat");
    expect(only).not.toContain("Fragt Gustav etwas oder braucht eine Automation dich, steht es hier.");
  });

  test.each([
    [
      "chat_missing",
      "Morgenbriefing braucht einen Chat",
      "Sie schreibt nichts, bis du einen Chat wählst.",
      "Chat wählen …",
      "It writes nothing until you choose a chat.",
      "Choose a chat …",
    ],
    [
      "secret",
      "Kontostand braucht ein Secret",
      "Sie läuft erst wieder, wenn ihr Secret gesetzt ist.",
      "Ansehen",
      "It runs again once its secret is set.",
      "View",
    ],
    [
      "mandate",
      "Rückfragen sammeln braucht deine Bestätigung",
      "Sie läuft erst wieder, wenn du sie bestätigst.",
      "Ansehen",
      "It runs again once you confirm it.",
      "View",
    ],
    [
      "access",
      "Stoffpreise prüfen braucht Zugriff",
      "Ihr fehlt Zugriff auf eines ihrer Ziele.",
      "Ansehen",
      "It lacks access to one of its targets.",
      "View",
    ],
  ] as const)(
    "an automation that needs the person says what %s means and names its way out, in German and English",
    (reason, short, meaning, action, english, englishAction) => {
      const entry = fixtures.WAITING_AUTOMATIONS.find((item) => item.reason === reason)!;
      const page = (locale: Locale) => render(locale, { ...fixtures.waitingFixture("leer"), initialAutomations: [entry] });
      const html = page("de");
      for (const part of [short, meaning, action]) expect(visible(html)).toContain(part);
      expect(html).toContain(`href="${entry.href!.replace(/&/g, "&amp;")}"`);
      for (const part of [english, englishAction]) expect(visible(page("en"))).toContain(part);
    },
  );

  test("an automation whose chat is archived offers to restore it; a deleted chat offers only to choose one", () => {
    const entry = {
      ...fixtures.WAITING_AUTOMATIONS.find((item) => item.reason === "chat_missing")!,
      archivedChat: { id: "Brief1", title: "Morgenbriefing" },
    };
    const page = (locale: Locale, archived = true) => {
      const { archivedChat, ...deleted } = entry;
      return render(locale, {
        ...fixtures.waitingFixture("leer"),
        initialAutomations: [archived ? { ...deleted, archivedChat } : deleted],
      });
    };
    const de = visible(page("de"));
    for (const part of [
      "Morgenbriefing braucht einen Chat",
      "Sie schreibt nichts, bis du einen Chat wählst oder diesen wiederherstellst.",
      "Chat wiederherstellen",
    ])
      expect(de).toContain(part);
    for (const part of ["It writes nothing until you choose a chat or restore this one.", "Restore chat"])
      expect(visible(page("en"))).toContain(part);
    expect(visible(page("de", false))).not.toContain("Chat wiederherstellen");
  });

  test("an automations read Core could not answer says so and offers to try again", () => {
    const html = render("de", { ...fixtures.waitingFixture("automation"), initialAutomations: null });
    expect(visible(html)).toContain("Automationen, die dich brauchen, konnten nicht geladen werden.");
    expect(visible(html)).toContain("Erneut versuchen");
  });

  test("empty, loading, a first read that failed, and long", () => {
    expect(visible(waiting("leer"))).toContain("Fragt Gustav etwas oder braucht eine Automation dich, steht es hier.");
    expect(visible(waiting("leer", "en"))).toContain("When Gustav asks something or an automation needs you, it shows here.");
    const loading = waiting("laedt");
    expect(loading).toContain('data-k2-part="Loading"');
    expect(count(loading, 'class="cloud-approval"')).toBe(0);
    const failed = visible(waiting("fehler"));
    expect(failed).toContain("Die offenen Fragen konnten nicht geladen werden.");
    expect(failed).toContain("Offene Freigaben bleiben offen. Ohne deine Zustimmung führt Gustav sie nicht aus.");
    expect(failed).toContain("Erneut versuchen");
    expect(visible(waiting("fehler", "en"))).toContain("The open questions could not be loaded.");
    expect(count(waiting("lang"), 'class="cloud-approval"')).toBe(3);
  });

  test("the server's first page already carries Load more when there is more", () => {
    const first = fixtures.waitingFixture("normal");
    const last = first.questions().at(-1)!;
    const html = render("de", {
      ...first,
      questionsPage: () => ({ items: first.questions(), count: 21, nextCursor: { createdAt: last.createdAt, id: last.id } }),
    });
    expect(visible(html)).toContain("Mehr laden");
    expect(html).not.toContain('data-k2-part="Loading"');
    expect(count(html, 'class="cloud-approval"')).toBe(2);
  });

  // 3d: a status is a result word with its sign; never "Passt", "OK", "Gut" or "Fertig". Nothing technical shows either.
  test("no state shows a forbidden status word or an identifier", () => {
    const forbidden = /\b(Passt|OK|Okay|Gut|Fertig)\b/;
    const technical = /\bc_[a-z0-9]{4,}\b|[0-9a-f]{8}-[0-9a-f]{4}-|\bcron\b|\*\/\d|code\.ts|entrypoint/;
    for (const locale of ["de", "en"] as const)
      for (const state of STATES) {
        const text = visible(waiting(state, locale));
        expect(text).not.toMatch(forbidden);
        expect(text).not.toMatch(technical);
      }
  });
});
