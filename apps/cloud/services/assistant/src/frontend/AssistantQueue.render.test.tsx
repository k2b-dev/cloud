import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../../../../../packages/ui/test/ssr-test-plugin";
import type { AssistantQueueEntry, AssistantQueueProps } from "./AssistantQueue";

const root = mkdtempSync(resolve(tmpdir(), "assistant-queue-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
afterAll(() => rmSync(root, { recursive: true, force: true }));

const [{ default: AssistantQueue }, { default: AssistantQueueBoxV2 }, { LocaleProvider }] = await Promise.all([
  import("./AssistantQueue"),
  import("./v2/AssistantQueueBoxV2"),
  import("@k2b/ui"),
]);

const ENTRIES: AssistantQueueEntry[] = [
  {
    id: "q1",
    text: "Und markiere die Buchungen über 300 €",
    origin: { kind: "person", id: "u1", name: "Lena Vogt" },
    state: "pending",
    authorIsViewer: true,
    mayEdit: true,
    maySend: true,
    mayRemove: true,
  },
  {
    id: "q2",
    text: "Briefing für Montag",
    origin: { kind: "automation", id: "a1", name: "Morgen-Briefing" },
    state: "pending",
    authorIsViewer: false,
    mayEdit: false,
    maySend: true,
    mayRemove: true,
  },
  {
    id: "q3",
    text: "Bitte prüfe die Anzahlung",
    origin: { kind: "chat", id: "c1", name: "Messe Köln" },
    state: "pending",
    authorIsViewer: false,
    mayEdit: true,
    maySend: true,
    mayRemove: true,
  },
];

const html = (props: Partial<AssistantQueueProps> = {}, locale = "de", view: "line" | "box" = "line") =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale,
      get children() {
        return createComponent(view === "box" ? AssistantQueueBoxV2 : AssistantQueue, {
          entries: ENTRIES,
          layout: "line",
          sendingId: null,
          failedIds: new Set<string>(),
          busy: false,
          onSendNow: () => undefined,
          onEdit: () => undefined,
          onRemove: () => undefined,
          ...props,
        });
      },
    }),
  );
/** The action places of each row, in order: a button's name, the ring, or the empty place. */
const places = (markup: string) =>
  markup
    .split('class="assistant-queue__row ')
    .slice(1)
    .map((row) =>
      [...row.matchAll(/<button[^>]*aria-label="([^"]+)"|role="status" aria-label="[^"]+"|class="assistant-queue__slot"/g)].map((match) =>
        match[1] ? match[1] : match[0].startsWith("role") ? "ring" : "slot",
      ),
    );
/** Text on screen: without tags and without the tooltips, which are closed popovers until a pointer or focus opens them. */
const visibleText = (markup: string) => markup.replace(/<span[^>]*role="tooltip"[^>]*>[^<]*<\/span>/g, "").replace(/<[^>]+>/g, " ");

describe("queued messages", () => {
  test.each([
    { locale: "de", name: "Wecker" },
    { locale: "en", name: "Alarm" },
  ])("an alarm keeps its own sign and planned time in $locale", ({ locale, name }) => {
    const markup = html(
      {
        timeZone: "Europe/Berlin",
        entries: [
          {
            id: "alarm-message",
            text: "Prüfe die Anzahlung",
            origin: { kind: "wakeup", id: "alarm1", name, scheduledAt: "2026-11-18T15:00:00.000Z" },
            state: "pending",
            authorIsViewer: false,
            mayEdit: true,
            maySend: true,
            mayRemove: true,
          },
        ],
      },
      locale,
    );
    expect(visibleText(markup)).toContain(`${name} 16:00`);
    expect(markup).toContain("assistant-queue__sign ti ti-alarm");
    expect(markup).toContain('data-kind="wakeup"');
    expect(places(markup)[0]).toEqual(locale === "de" ? ["Bearbeiten", "Entfernen", "Jetzt senden"] : ["Edit", "Remove", "Send now"]);
  });

  // QU replaces AssistantQueuedMessages; keep feat/code's distinct infrastructure failure states in its successor.
  test("a pending infrastructure failure names the automatic retry and keeps removal available", () => {
    const markup = html({ entries: [{ ...ENTRIES[0]!, state: "failed", error: "dispatch_failed", retrying: true }] }, "en");
    expect(visibleText(markup)).toContain("Could not start. Retrying shortly.");
    expect(places(markup)[0]).toEqual(["Edit", "Remove", "Send again"]);
    expect(visibleText(markup)).not.toContain("Please retry or remove");
  });

  test("an expired infrastructure failure asks for retry or removal without promising an automatic attempt", () => {
    const markup = html({ entries: [{ ...ENTRIES[0]!, state: "failed", error: "dispatch_failed", retrying: false }] }, "en");
    expect(visibleText(markup)).toContain("Could not start. Please retry or remove.");
    expect(places(markup)[0]).toEqual(["Edit", "Remove", "Send again"]);
    expect(visibleText(markup)).not.toContain("Retrying shortly");
  });

  test.each([
    ["de", "line", "Nicht gesendet: Sie nennt eine Datei aus einem Projekt, und Projekte gibt es nicht mehr. Bearbeite die Nachricht"],
    ["en", "line", "Not sent: it refers to a file of a Project, and Projects no longer exist. Edit the message"],
    ["de", "box", "Nicht gesendet: Sie nennt eine Datei aus einem Projekt, und Projekte gibt es nicht mehr. Bearbeite die Nachricht"],
    ["en", "box", "Not sent: it refers to a file of a Project, and Projects no longer exist. Edit the message"],
  ] as const)("a message with a file of a former Project keeps its text and says why and what to do (%s, %s)", (locale, view, reason) => {
    const markup = html({ entries: [{ ...ENTRIES[0]!, state: "failed", error: "project_file_gone" }] }, locale, view);
    expect(visibleText(markup)).toContain(reason);
    expect(visibleText(markup)).toContain(ENTRIES[0]!.text);
  });

  test("rows keep the order of arrival with three sign buttons in fixed places", () => {
    const markup = html();
    expect([...markup.matchAll(/data-entry="([^"]+)"/g)].map((match) => match[1])).toEqual(["q1", "q2", "q3"]);
    expect(places(markup)).toEqual([
      ["Bearbeiten", "Entfernen", "Jetzt senden"],
      ["slot", "Entfernen", "Jetzt senden"],
      ["Bearbeiten", "Entfernen", "Jetzt senden"],
    ]);
  });

  test("buttons are named by aria-label only; no visible Send now in either language", () => {
    for (const [locale, word] of [
      ["de", "Jetzt senden"],
      ["en", "Send now"],
    ] as const) {
      const markup = html({}, locale);
      expect(markup).toContain(`aria-label="${word}"`);
      expect(visibleText(markup)).not.toContain(word);
    }
  });

  test("the row previews the next entry with its source; the list names each source right behind the text", () => {
    const markup = html({ entries: [ENTRIES[1]!, ENTRIES[2]!] });
    expect(markup).toContain('class="assistant-queue__head"');
    expect(visibleText(markup)).toContain("Code „Morgen-Briefing“");
    expect(visibleText(markup)).toContain("Chat „Messe Köln“");
    expect(markup).toMatch(
      /class="assistant-queue__text" title="Briefing für Montag">Briefing für Montag<\/span><span class="assistant-queue__origin">/,
    );
  });

  test("sending shows a ring for status and disables all other buttons; a failed entry reads Not sent and Send again", () => {
    const sending = html({ sendingId: "q2" });
    expect(places(sending)[1]).toEqual(["slot", "Entfernen", "ring"]);
    expect(
      [...sending.matchAll(/<button[^>]*class="[^"]*k2b-icon-button[^"]*"[^>]*>/g)].every((match) => match[0].includes("disabled")),
    ).toBe(true);
    const failed = html({ failedIds: new Set(["q1"]) });
    expect(places(failed)[0]).toEqual(["Bearbeiten", "Entfernen", "Erneut senden"]);
    expect(visibleText(failed)).toContain("Nicht gesendet");
  });

  test("beside Waiting for you the queue is the chip Queued · n", () => {
    const markup = html({ layout: "chip" });
    expect(markup).not.toContain('class="assistant-queue__head"');
    expect(visibleText(markup).replace(/\s+/g, " ")).toContain("Vorgemerkt · 3");
  });

  test("the order speaks for itself: no line explains it", () => {
    expect(html()).not.toContain("Der Reihe nach");
    expect(html({}, "en")).not.toContain("In order");
  });
});
