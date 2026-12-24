import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocaleProvider } from "@k2b/ui";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../../../../../../packages/ui/test/ssr-test-plugin";
import type { ConversationContentSummary } from "../../service/conversation-summary";
import { summaryState } from "./mail-summary-fixtures";

const root = mkdtempSync(join(tmpdir(), "mail-summary-card-render-tests-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

process.once("exit", () => rmSync(root, { recursive: true, force: true }));

const { default: MailConversationSummaryCard, showsConversationSummary } = await import("./MailConversationSummaryCard.tsx");

const NOW = Date.parse("2026-10-26T08:50:00.000Z");
const automationSummary = (overrides: Partial<ConversationContentSummary> = {}) =>
  summaryState({
    summary:
      "- Neues Angebot: 500 Visitenkarten auf 350 g Naturpapier für 214 € netto.\n- Lieferung am 6.11. nur mit Freigabe bis Mi., 29.10.",
    source: "automation",
    generatedAt: "2026-10-26T08:47:00.000Z",
    coveredMessageCount: 5,
    ...overrides,
  });

const render = (state: ConversationContentSummary, locale: "de" | "en" = "de", canEdit = true, defaultExpanded = true) =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale,
      get children() {
        return createComponent(MailConversationSummaryCard, {
          state,
          canEdit,
          onEdit: () => undefined,
          defaultExpanded,
          now: () => NOW,
        });
      },
    }),
  );

describe("MailConversationSummaryCard", () => {
  test("collapsed, the summary is one row: neutral label, the text on one line, and a chevron that opens it", () => {
    const html = render(automationSummary(), "de", true, false);
    expect(html).toContain('class="mail-summary-row"');
    expect(html).not.toContain("data-mail-summary-ai");
    expect(html).toContain("Kurz gesagt");
    expect(html).toContain('aria-expanded="false"');
    // The line shows the text without Markdown marks; the tools wait until the row opens.
    expect(html).toContain("Neues Angebot: 500 Visitenkarten auf 350 g Naturpapier für 214 € netto. Lieferung am 6.11.");
    expect(html).not.toContain("<li>");
    expect(html).not.toContain('aria-label="Neu schreiben"');
    expect(html).not.toContain("Nächster Schritt");
  });

  test("an expanded note shows tools and the source of the text", () => {
    const html = render(automationSummary());
    expect(html).toContain('data-mail-conversation-summary="text"');
    expect(html).not.toContain("data-mail-summary-ai");
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain("Kurz gesagt");
    expect(html).not.toContain('aria-label="Neu schreiben"');
    expect(html).toContain('aria-label="Zusammenfassung bearbeiten"');
    expect(html).toContain('aria-label="Wie diese Zusammenfassung entstand"');
    expect(html).toContain("<li>Neues Angebot: 500 Visitenkarten");
    expect(html).not.toContain("Nächster Schritt");
    expect(html).toContain("Freigabe bis Mi., 29.10.");
    expect(html).toContain("Von einer Automation geschrieben · vor 3 Min.");
  });

  test("a text a person wrote stays neutral: no ✦, no plum", () => {
    const html = render(
      summaryState({
        summary: "Zahlen abgestimmt, Rechnung nächste Woche.",
        source: "person",
        author: { kind: "user", id: "U1", name: "Lisa Brandt" },
        generatedAt: "2026-10-26T06:50:00.000Z",
      }),
    );
    expect(html).not.toContain("data-mail-summary-ai");
    expect(html).not.toContain("✦");
    expect(html).toContain("Von Lisa Brandt geschrieben · vor 2 Std.");
    expect(html).not.toContain('aria-label="Neu schreiben"');
  });

  test("prepared automation text names its origin in both locales", () => {
    const state = summaryState({ summary: "Prepared text", source: "automation" });
    const de = render(state);
    expect(de).toContain("Von einer Automation geschrieben");
    expect(de).toContain("Von einer Automation vorbereitet.");
    expect(de).not.toContain("Von einer Person geschrieben");
    expect(render(state, "en")).toContain("Written by an automation");
  });

  test("new messages since this version leave the original text visible", () => {
    const html = render(automationSummary({ newMessagesSince: 1 }));
    expect(html).toContain("1 neue Nachricht seit dieser Fassung");
    expect(html).not.toContain(">Fortschreiben<");
    expect(render(automationSummary({ newMessagesSince: 3 }), "en")).toContain("3 new messages since this version");
  });

  test("readers cannot change the summary", () => {
    const html = render(automationSummary({ newMessagesSince: 2 }), "de", false);
    expect(html).not.toContain('aria-label="Neu schreiben"');
    expect(html).not.toContain('aria-label="Zusammenfassung bearbeiten"');
    expect(html).not.toContain(">Fortschreiben<");
  });

  test("the reader shows only saved summaries", () => {
    expect(showsConversationSummary(null)).toBe(false);
    expect(showsConversationSummary(summaryState())).toBe(false);
    expect(showsConversationSummary(summaryState({ summary: "x" }))).toBe(true);
  });
});
