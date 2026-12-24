import { expect, test } from "bun:test";
import { ApprovalError } from "./client";
import { approvalErrorMessage } from "./feedback-message";
import { appApprovalMessages } from "./messages";

test("app approval UI has complete English and German messages", () => {
  expect(appApprovalMessages.check()).toEqual([]);
  expect(appApprovalMessages.resolve(["de-CH"]).t.pair).toBe("Gerät koppeln");
});

test.each(["en", "de-CH"])("account method policy feedback uses localized words (%s)", (locale) => {
  expect(approvalErrorMessage(new ApprovalError("SIGN_IN_METHOD_UNAVAILABLE", 403), appApprovalMessages.resolve([locale]).t)).toBe(
    locale === "en" ? "This sign-in method is unavailable for this account." : "Dieser Anmeldeweg ist für dieses Konto nicht verfügbar.",
  );
});
