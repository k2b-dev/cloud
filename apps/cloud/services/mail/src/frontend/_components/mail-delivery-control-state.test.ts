import { describe, expect, test } from "bun:test";
import { deliveryExplanation, type MailMessageDelivery, mailDeliveryKind } from "./mail-delivery-control-state";

const delivery = (overrides: Partial<MailMessageDelivery>): MailMessageDelivery => ({
  submissionId: "00000000-0000-4000-8000-0000000000d1",
  draftId: "Drf001",
  state: "sent",
  attempt: 1,
  maxAttempts: 5,
  scheduledAt: "2026-11-27T10:00:00.000Z",
  undoUntil: null,
  acceptedAt: null,
  lastErrorCode: null,
  lastErrorMessage: null,
  acceptedRecipients: [],
  rejectedRecipients: [],
  ...overrides,
});

describe("mailDeliveryKind", () => {
  test("names what a delivery that needs the person is, as both readers show it", () => {
    expect(mailDeliveryKind(delivery({ state: "undo_window", undoUntil: "2026-11-27T10:00:30.000Z" }))).toBe("undo");
    expect(mailDeliveryKind(delivery({ state: "scheduled" }))).toBe("scheduled");
    expect(mailDeliveryKind(delivery({ state: "scheduled", lastErrorCode: "SMTP_TRANSIENT_REJECTION" }))).toBe("retrying");
    expect(mailDeliveryKind(delivery({ state: "scheduled", lastErrorCode: "MAILBOX_AUTH_REQUIRED" }))).toBe("signIn");
    expect(mailDeliveryKind(delivery({ state: "failed", lastErrorCode: "SMTP_NO_RECIPIENTS_ACCEPTED" }))).toBe("failed");
    expect(mailDeliveryKind(delivery({ state: "reconciled_unsent" }))).toBe("failed");
    expect(mailDeliveryKind(delivery({ state: "needs_attention", lastErrorCode: "SMTP_PARTIAL_ACCEPTANCE" }))).toBe("partial");
    expect(mailDeliveryKind(delivery({ state: "unknown" }))).toBe("unclear");
    expect(mailDeliveryKind(delivery({ state: "needs_attention", lastErrorCode: "AMBIGUOUS_SMTP_OUTCOME" }))).toBe("unclear");
    expect(mailDeliveryKind(delivery({ state: "needs_attention", lastErrorCode: "SENT_APPEND_FAILED" }))).toBe("sentCopy");
    expect(mailDeliveryKind(delivery({ state: "needs_attention" }))).toBe("attention");
  });
});

describe("deliveryExplanation", () => {
  test("says why the order of a mail no longer counted, what helps, and that the draft is there", () => {
    const explain = (lastErrorCode: string, locale: string) => deliveryExplanation(delivery({ state: "failed", lastErrorCode }), locale);
    expect(explain("SIGN_IN_ENDED", "en")).toMatch(
      /^The sign-in of the program .* You can send the message now, .* still available as a draft/,
    );
    expect(explain("ACCOUNT_BLOCKED", "en")).toMatch(/^The service account behind .* Ask an administrator, .* still available as a draft/);
    expect(explain("ACCESS_REVOKED", "en")).toMatch(/^The account behind .* manages the mailbox .* still available as a draft/);
    expect(explain("SIGN_IN_ENDED", "de")).toMatch(
      /^Die Anmeldung des Programms, .* kann jetzt gesendet .* weiterhin als Entwurf verfügbar/,
    );
    expect(explain("ACCOUNT_BLOCKED", "de")).toMatch(/^Das Dienstkonto .* Die Administration .* weiterhin als Entwurf verfügbar/);
    expect(explain("ACCESS_REVOKED", "de")).toMatch(/^Das Konto .* das Postfach verwaltet, .* weiterhin als Entwurf verfügbar/);
  });
});
