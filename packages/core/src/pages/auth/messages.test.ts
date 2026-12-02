import { expect, test } from "bun:test";
import { authMessages, signInFailure } from "./messages";

// The FreeIPA sign-in sends why it failed as a stable `code` (packages/cloud/src/services/auth-flows/ipa.ts); the page
// says it in its own language instead of the server's English message (#4863).
const reasons = [
  "invalid_credentials",
  "user_not_synced",
  "user_not_found",
  "category_disabled",
  "account_expired",
  "account_locked",
  "account_out_of_scope",
  "sync_unavailable",
];

test("German visitor prose keeps E-Mail-Adresse together while form labels keep their established names", () => {
  const t = authMessages.resolve(["de"]).t;
  for (const sentence of [
    t.selfRegistrationEmailDescription,
    t.existingEmailDescription,
    t.selfRegistrationHint,
    t.organizationEmailDescription,
    t.resetRequestDescription,
  ]) {
    expect(sentence).toContain("E-\u2060Mail-\u2060Adresse");
    expect(sentence).not.toContain("E-Mail-Adresse");
  }
  expect(t.emailAddress).toBe("E-Mail-Adresse");
  expect(t.emailOrUsername).toBe("E-Mail oder Kürzel");
  expect(t.usernameOrEmail).toBe("Benutzername oder E-Mail-Adresse");
});

test("every reason a FreeIPA sign-in fails for has its words in English and German", () => {
  for (const locale of ["en", "de"] as const) {
    const t = authMessages.resolve([locale]).t;
    const words = reasons.map((reason) => signInFailure(t, reason));
    expect(
      words.every((text) => typeof text === "string" && text.length > 0),
      locale,
    ).toBe(true);
    expect(new Set(words).size, locale).toBe(reasons.length);
  }
  expect(signInFailure(authMessages.resolve(["de"]).t, "invalid_credentials")).toBe("Benutzername oder Passwort stimmt nicht.");
  // an unknown reason keeps the server's message
  expect(signInFailure(authMessages.resolve(["de"]).t, "something_new")).toBeUndefined();
  expect(signInFailure(authMessages.resolve(["de"]).t, undefined)).toBeUndefined();
});
