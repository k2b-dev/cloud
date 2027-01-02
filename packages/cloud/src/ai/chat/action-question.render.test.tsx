import { describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { createDomTestHarness } from "../../../../ui/test/dom";
import { registerSsrTestPlugin } from "../../../../ui/test/ssr-test-plugin";
import { capabilityApprovalText, capabilityChatAsksText } from "../../_internal/capability-sentences";
import { legacyReviewView } from "../../capabilities/legacy-review-view";
import type { ApprovalPage } from "../../contracts/approvals";
import { CapabilityActionCallReviewSchema, CapabilityActionReviewPresentationSchema } from "../../contracts/capabilities";
import type { AiStoredActionReview } from "../action-review";
import { cloudToolReview } from "../tool-sentences";

const root = mkdtempSync(resolve(tmpdir(), "cloud-action-question-tests-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { renderToString } = await import("solid-js/web");
const { ApprovalCard } = await import("../../approvals/ApprovalCard");
const { approvalCard } = await import("../../approvals/approval-card");
const { ActionDetails } = await import("./action-details");
const { default: Approvals } = await import("../../approvals/Approvals");
const { toolActionCard } = await import("./action-card");
const { actionMessages } = await import("./action-messages");
const { legacyOutcomeWords } = await import("./tool-action-words");
const { actionFixtures, storedLegacyReviews, FIXTURE_AT } = await import("./action-question.fixtures");

type Props = Parameters<typeof ApprovalCard>[0];
const block = () => actionFixtures("de").mail!.block;
const card = (review?: AiStoredActionReview) => {
  const source = block();
  return toolActionCard(
    { ...source, ...(review ? { review } : {}) },
    {
      locale: "de",
      timeZone: "UTC",
      outcome: legacyOutcomeWords(source, "de", "UTC"),
    },
  );
};
const defaults = (): Props => ({
  card: card(),
  state: "open",
  timeZone: "UTC",
  onConfirm: () => {},
  onDecline: () => {},
  outcome: { lines: {}, current: "" },
});
const dom = createDomTestHarness();
dom.cleanup();
const parser = new dom.window.DOMParser();
const parse = (html: string) => parser.parseFromString(html, "text/html").body;
const render = (patch: Partial<Props> = {}) => parse(renderToString(() => createComponent(ApprovalCard, { ...defaults(), ...patch })));
const renderDetails = (value: Props["card"]) => parse(renderToString(() => createComponent(ActionDetails, { card: value })));
const words = (node: { outerHTML: string }) => {
  const copy = parse(node.outerHTML);
  for (const element of copy.querySelectorAll("span, div, p, button, li")) element.after(" ");
  return copy.textContent?.replace(/\s+/g, " ").trim() ?? "";
};

describe("ApprovalCard at the public rendering seam", () => {
  test("fixtures use view; stored metadata is not part of the app writing contract", () => {
    for (const locale of ["de", "en"] as const)
      for (const fixture of Object.values(actionFixtures(locale))) {
        const review = fixture.block.review;
        if (!review || !("sentence" in review)) continue;
        const { draft: _draft, contentRef: _ref, incomplete: _incomplete, ...written } = review;
        expect(CapabilityActionCallReviewSchema.safeParse(written).success).toBe(true);
        expect(written).not.toHaveProperty("preview");
        expect(written).not.toHaveProperty("content");
      }
  });

  test("one summary shows source, sentence and reason; complete details wait behind See everything", () => {
    const body = render();
    const frame = body.querySelector(".cloud-approval-frame")!;
    expect(frame.getAttribute("aria-label")).toBe("Freigabe · Mail");
    expect(frame.querySelectorAll(".ti-shield-check")).toHaveLength(1);
    expect(frame.querySelector(".ti-mail")).toBeNull();
    expect(words(body)).toContain("Alles ansehen");
    expect(words(body)).toContain("Ich frage, weil das Cloud verlässt.");
    expect(body.querySelector(".cloud-action-details")).toBeNull();
    const details = renderDetails(card());
    for (const value of ["An", "Von", "Lea Berg", "Betreff", "Text"]) expect(words(details)).toContain(value);
    expect(details.querySelector('input[value="Wartungsfenster Dienstag"]')?.hasAttribute("readonly")).toBe(true);
  });

  test("send decisions stay on the card while details and remembering stay separate", () => {
    const body = render({ remember: { onSelect: () => {} } });
    const actions = body.querySelector(".k2b-notice-card__actions")!;
    expect(words(actions)).toContain(card().confirm.label);
    expect(words(actions)).toContain("Nicht senden");
    expect(words(actions)).not.toContain("Alles ansehen");
    expect(words(body.querySelector(".k2b-notice-card__description")!)).toContain("Alles ansehen");
    expect(body.querySelector('input[type="checkbox"]')).toBeNull();
  });

  test("sending, success with time, and failure show only the supplied quiet facts", () => {
    for (const [state, tone, fact] of [
      ["sending", "running", "Mail bestätigt den Auftrag noch."],
      ["decided", "done", "Mail hat den Versandauftrag übernommen."],
      ["decided", "error", "Nichts ging raus. Versuch es noch einmal."],
    ] as const) {
      const body = render({
        state,
        outcome: {
          lines: {
            now: { tone, text: [{ kind: "text", text: "Der Zustand." }], detail: fact, time: tone === "done" ? "14:52" : undefined },
          },
          current: "now",
        },
      });
      const quiet = body.querySelector(".k2b-notice-card__detail-text")!.textContent;
      expect(quiet).toContain(fact);
      if (tone === "done") expect(quiet).toContain("14:52");
    }
  });

  test.each(["de", "en"] as const)("a question that the chat asks, and not the app, says so on every card, in %s", (locale) => {
    const source = { ...block(), review: undefined };
    const context = { locale, timeZone: "UTC", outcome: legacyOutcomeWords(source, locale, "UTC") };
    for (const chatAsks of [true, false]) {
      const message = capabilityApprovalText({ appName: "Mail", subject: "Labels", review: "Name: Example", chatAsks, locale });
      const approval = { message, allowAlways: false };
      const chatCard = toolActionCard({ ...source, approval }, context);
      const codeCard = toolActionCard({ ...source, name: "code_run", presentation: undefined, approval }, context);
      const listCard = approvalCard({ review: null, sentence: message, action: "labels.set", appName: "Mail" }, locale, "UTC");
      for (const shown of [chatCard, codeCard, listCard]) {
        expect(shown.reason.text === capabilityChatAsksText(locale)).toBe(chatAsks);
        // The sentence is the reason and no row of its own.
        expect(JSON.stringify({ ...shown, reason: null })).not.toContain(capabilityChatAsksText(locale));
      }
    }
    const changed = ["Mail changed this action.", "Mail: Labels", capabilityChatAsksText(locale)].join("\n");
    const again = toolActionCard(
      { ...source, name: "code_run", presentation: undefined, approval: { message: changed, allowAlways: false } },
      context,
    );
    expect(again.reason.text).toBe("Mail changed this action.");
  });

  test("a website read with ask=sends keeps its own decisions and never invents a mail receipt", () => {
    const source = block();
    const review = cloudToolReview("web_extract", { url: "https://example.com" }, "de");
    if (!review) throw new Error("Missing website review");
    const site = toolActionCard(
      { ...source, name: "web_extract", presentation: undefined, review: { ...review, ask: "sends" } },
      { locale: "de", timeZone: "UTC", outcome: legacyOutcomeWords(source, "de", "UTC") },
    );
    const open = render({ card: site });
    const labels = [...open.querySelectorAll(".k2b-notice-card__actions button")].map((node) => node.textContent);
    expect(labels).toEqual(["Nicht lesen", "Seite lesen"]);
    for (const state of ["sending", "decided", "expired"] as const) {
      const body = render({
        card: site,
        state,
        outcome: {
          current: "now",
          lines: {
            now: {
              tone: state === "sending" ? "running" : "done",
              text: site.forms.done,
              time: "14:52",
            },
          },
        },
      });
      expect(body.querySelector(".k2b-notice-card__detail-text")?.textContent).toBe("14:52");
      expect(words(body)).not.toContain("Nachricht wurde gesendet");
      expect(words(body)).not.toContain("Cloud sendet");
    }
    const withoutTime = render({
      card: site,
      state: "decided",
      outcome: { current: "done", lines: { done: { tone: "done", text: site.forms.done } } },
    });
    expect(withoutTime.querySelector(".k2b-notice-card__detail-text")?.textContent).toBe("");
  });
  test("consequences stay a list with their change markers", () => {
    const source = actionFixtures("de").share!.block;
    const body = renderDetails(toolActionCard(source, { locale: "de", timeZone: "UTC", outcome: legacyOutcomeWords(source, "de", "UTC") }));
    const changes = body.querySelector('.cloud-action-details__changes[aria-label="Was sich ändert"]')!;
    expect(changes.querySelectorAll("li")).toHaveLength(3);
    expect(changes.querySelector('li[data-mark="added"]')?.textContent).toContain("Tom kann alles darin ansehen");
  });

  test("native detail and rule views retain status, file facts and before values", () => {
    for (const [key, values] of [
      ["task", ["Backups testen", "Offen", "Lea Berg", "Team Ops"]],
      ["share", ["Rechnungen 2026", "48 Dateien in 3 Ordnern"]],
      ["fields", ["IBAN", "DE89 3704 0044 0532 0130 00"]],
      ["routine", ["Neue Aufgaben zusammenfassen", "Liest neue Aufgaben, keine Termine."]],
    ] as const) {
      const source = actionFixtures("de")[key]!.block;
      const body = renderDetails(
        toolActionCard(source, { locale: "de", timeZone: "UTC", outcome: legacyOutcomeWords(source, "de", "UTC") }),
      );
      for (const value of values) expect(words(body)).toContain(value);
      if (key === "fields") expect(body.querySelector("s")?.textContent).toBe("DE02 1203 0000 0000 2020 51");
    }
  });

  test("remember stays in details without repeating the app or asking policy on the card", () => {
    expect(render().querySelector('input[type="checkbox"]')).toBeNull();
    expect(words(render())).not.toContain("Fragt jedes Mal");
    const remembered = render({ remember: { onSelect: () => {} } });
    expect(remembered.querySelector('input[type="checkbox"]')).toBeNull();
    expect(words(remembered)).toContain("Alles ansehen");
    expect(words(remembered)).not.toContain("Fragt jedes Mal");
  });

  test("expiry uses a fixed clock", () => {
    const now = spyOn(Date, "now").mockReturnValue(Date.parse(FIXTURE_AT));
    try {
      expect(words(render({ expiresAt: "2026-10-17T12:11:00.000Z" }))).toContain("Läuft ab in 9 Min.");
      // Longer waits read in the largest whole unit and never promise more time than is left.
      expect(words(render({ expiresAt: "2026-10-18T11:01:00.000Z" }))).toContain("Läuft ab in 22 Std.");
      expect(words(render({ expiresAt: "2026-10-18T12:02:00.000Z" }))).toContain("Läuft ab in 1 Tag");
      expect(words(render({ expiresAt: "2026-10-18T12:02:00.000Z" }))).not.toContain("1.440");
      // The card reads the exact time left, not minutes rounded up: 59 min 1 s is still 59 minutes.
      expect(words(render({ expiresAt: "2026-10-17T13:01:01.000Z" }))).toContain("Läuft ab in 59 Min.");
      expect(words(render({ expiresAt: "2026-10-18T12:01:59.000Z" }))).toContain("Läuft ab in 23 Std.");
      expect(words(render({ expiresAt: "2026-10-17T12:02:59.000Z" }))).toContain("Läuft gleich ab");
    } finally {
      now.mockRestore();
    }
  });

  test("each unit of an expiry rounds down at its edge, in German and English", () => {
    const left = (hours: number, minutes: number, seconds: number) => ((hours * 60 + minutes) * 60 + seconds) * 1000;
    const cases = [
      [left(0, 59, 1), "Läuft ab in 59 Min.", "Expires in 59 min."],
      [left(1, 0, 0), "Läuft ab in 1 Std.", "Expires in 1 hr."],
      [left(23, 59, 59), "Läuft ab in 23 Std.", "Expires in 23 hr."],
      [left(24, 0, 0), "Läuft ab in 1 Tag", "Expires in 1 day"],
    ] as const;
    for (const [milliseconds, de, en] of cases) {
      expect(actionMessages("de").expiresIn({ milliseconds })).toBe(de);
      expect(actionMessages("en").expiresIn({ milliseconds })).toBe(en);
    }
  });

  test("an old review whose only content is its read link keeps the details with that link", () => {
    const legacy: AiStoredActionReview = {
      legacy: { question: "Send it?", rows: [], links: [{ rel: "open", href: "/app/mail/drafts/d1?revision=7" }] },
    };
    const linked = { ...card(legacy), view: [], links: [] };
    expect(linked.readMore).toBe("/app/mail/drafts/d1?revision=7");
    const body = render({ card: linked });
    expect(words(body)).toContain("Alles ansehen");
    const details = renderDetails(linked);
    expect(details.querySelector('a[href="/app/mail/drafts/d1?revision=7"]')).not.toBeNull();
    // Without that link, an old review has nothing to show and no details island.
    expect(renderDetails({ ...linked, readMore: undefined }).querySelector("a")).toBeNull();
  });

  for (const [state, tone, label] of [
    ["sending", "running", "Läuft"],
    ["decided", "done", "Erledigt"],
    ["decided", "off", "Abgelehnt"],
    ["expired", "off", "Abgelaufen"],
    ["decided", "error", "Fehlgeschlagen"],
    ["decided", "warning", "Unklar"],
  ] as const)
    test(`compact ${label} keeps head and one outcome`, () => {
      const body = render({
        state,
        outcome: { lines: { result: { tone, text: [{ kind: "text", text: "Ergebnis." }] } }, current: "result" },
      });
      expect(body.querySelector(".cloud-approval-frame")?.getAttribute("aria-label")).toBe("Freigabe · Mail");
      expect(body.querySelectorAll(".ti-shield-check")).toHaveLength(1);
      expect(body.querySelector("[role=status]")?.textContent).toBe(tone === "error" ? "" : "Ergebnis.");
      expect(body.querySelector("[role=alert]")?.textContent).toBe(tone === "error" ? "Ergebnis." : "");
      expect(words(body)).toContain("Ergebnis.");
      expect(body.querySelector(".k2b-chat-decision__details")).toBeNull();
      expect(body.querySelector(".k2b-chat-decision__answers")).toBeNull();
    });

  test("an editable draft starts in edit mode with a safe next step", () => {
    const body = render({ onEditDraft: async () => true });
    expect(body.querySelector('.cloud-approval-frame[data-mode="edit"]')).not.toBeNull();
    expect(body.querySelector(".cloud-approval-frame")?.getAttribute("aria-label")).toBe("Freigabe · Mail");
    expect(words(body)).toContain("Ohne Freigabe wird nichts versendet.");
    expect(words(body)).not.toContain("Verwerfen");
    expect(words(body)).toContain("Alles ansehen");
    expect(words(body)).toContain("An Lea Berg senden …");
    expect(body.querySelector(".cloud-blocks__field input")).toBeNull();
  });

  test("no editing without a callback or for a converted draft", () => {
    expect(render().querySelector('.cloud-approval-frame[data-mode="approve"]')).not.toBeNull();
    const parsed = CapabilityActionReviewPresentationSchema.parse(legacyReviewView(storedLegacyReviews("de").message));
    if (!("sentence" in parsed)) throw new Error("Expected converted view review");
    expect(parsed.draft?.editable).toBe(false);
    const body = render({ card: card(parsed), onEditDraft: async () => true });
    expect(body.querySelector('.cloud-approval-frame[data-mode="approve"]')).not.toBeNull();
    expect(words(body)).not.toContain("Verwerfen");
  });

  test("a large view blocks approval until the full proposal is loaded", () => {
    const source = actionFixtures("de").large!.block;
    const body = render({
      card: toolActionCard(source, { locale: "de", timeZone: "UTC", outcome: legacyOutcomeWords(source, "de", "UTC") }),
    });
    expect(words(body)).toContain("Vor der Freigabe den vollständigen Vorschlag lesen.");
    expect(body.querySelector(".cloud-action-details")).toBeNull();
    expect(words(body)).toContain("Alles ansehen");
    expect(body.querySelector("[data-approval-primary]")?.hasAttribute("disabled")).toBe(true);
  });

  const keyValues = {
    message: ["lea.berg@example.com", "Wartungsfenster Dienstag", "Wartungsplan-KW43.pdf"],
    page: ["Woche 42", "Wartungsfenster Dienstag", "Server-Update vorbereiten"],
    event: ["Retro", "Raum 2.14", "17. Okt. 2026, 15:00"],
    task: ["Backups testen", "Offen", "Restore auf Staging", "Lea Berg"],
    file: ["Rechnungen 2026", "48 Dateien in 3 Ordnern"],
    rule: ["Drei Abschnitte", "Team Ops", "Gibt mir keine neuen Rechte"],
    fields: ["IBAN", "DE02 1203 0000 0000 2020 51", "DE89 3704 0044 0532 0130 00"],
  };
  for (const [kind, stored] of Object.entries(storedLegacyReviews("de")))
    test(`stored ${kind} converts to visible values`, () => {
      const parsed = CapabilityActionReviewPresentationSchema.parse(legacyReviewView(stored));
      if (!("sentence" in parsed)) throw new Error("Expected converted view review");
      expect(parsed.draft?.editable).toBe(false);
      const body = renderDetails(card(parsed));
      for (const value of keyValues[kind as keyof typeof keyValues]) expect(words(body) + body.innerHTML).toContain(value);
    });

  test("one look: chat, flat panel and initial approvals page have identical decision subtrees", () => {
    const review = block().review!;
    if (!("sentence" in review)) throw new Error("Expected view review");
    const initial: ApprovalPage = {
      items: [
        {
          id: "00000000-0000-4000-8000-000000000001",
          app: { id: "mail", name: "Mail", icon: "ti ti-mail" },
          action: "draft.send",
          assurance: "confirm",
          sentence: "Send draft",
          review,
          requester: { kind: "chat", appId: "assistant", title: "Mail", href: "/app/assistant" },
          remember: { chat: false, always: false, website: false },
          createdAt: FIXTURE_AT,
          expiresAt: "2026-10-18T12:02:00.000Z",
        },
      ],
      count: 1,
      elsewhere: 0,
      nextCursor: null,
    };
    const same = { ...defaults(), card: { ...card(), app: { name: "Mail", icon: "ti ti-mail" } }, expiresAt: initial.items[0]!.expiresAt };
    const chat = parse(renderToString(() => createComponent(ApprovalCard, same)));
    const panel = parse(`<aside data-k2b-layer="flat">${renderToString(() => createComponent(ApprovalCard, same))}</aside>`);
    const page = parse(renderToString(() => createComponent(Approvals, { app: "mail", initial })));
    const signature = (host: ReturnType<typeof parse>) => {
      const root = host.querySelector(".cloud-approval-frame")!;
      return [root, ...root.querySelectorAll("*")].map((node) => ({
        tag: node.tagName,
        classes: [...node.classList].sort(),
        data: Object.fromEntries(
          [...node.attributes].filter((a) => a.name.startsWith("data-") && a.name !== "data-chat-anchor").map((a) => [a.name, a.value]),
        ),
      }));
    };
    expect(signature(panel)).toEqual(signature(chat));
    expect(signature(page)).toEqual(signature(chat));
  });
});
