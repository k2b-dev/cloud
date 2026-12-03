import { describe, expect, test } from "bun:test";
import { IPA_ACTIVE_CONFLICT, IPA_IDENTITY_CONFLICT, IPA_MISSING_CONFLICT } from "@k2b/cloud/services/ipa/reactivation";
import { adminAuthorityErrorMessage } from "@k2b/cloud/shared";
import { accountsApiErrorMessage, accountsApiMessages, checkAccountsApiMessages } from "./messages";

test.each([
  "LAST_ADMIN",
  "ADMIN_REMOVE_FIRST",
  "ADMIN_SCOPE_UNCERTAIN",
  "ADMIN_PREVIEW_CHANGED",
  "ADMIN_SOURCE_MANAGED",
  "ADMIN_UPGRADE_PENDING",
])("Accounts translates %s before the generic conflict fallback", (code) => {
  for (const locale of ["en", "de-CH"]) {
    const expected = adminAuthorityErrorMessage(code, locale);
    if (!expected) throw new Error(`Missing administrator message: ${code}`);
    expect(accountsApiErrorMessage(409, locale, "Raw service text", code)).toBe(expected);
  }
});

describe("Accounts API messages", () => {
  test("covers German with de-CH fallback", () => {
    expect(checkAccountsApiMessages()).toEqual([]);
    expect(accountsApiMessages("en").passwordReset).toBe(
      "Password reset. The user's sign-ins have ended; Cloud Login devices stay paired.",
    );
    expect(accountsApiMessages("de-CH").passwordReset).toBe(
      "Passwort zurückgesetzt. Die Anmeldungen der Person sind beendet; Geräte mit Cloud Login bleiben gekoppelt.",
    );
  });

  test("keeps concurrent request locales isolated", async () => {
    const [english, german] = await Promise.all([
      Promise.resolve().then(() => accountsApiErrorMessage(404, "en")),
      Promise.resolve().then(() => accountsApiErrorMessage(404, "de-CH")),
    ]);
    expect(english).toBe("The requested Accounts resource was not found");
    expect(german).toBe("Die angeforderte Accounts-Ressource wurde nicht gefunden");
  });
});

test("explains email conflicts without changing unrelated conflict messages", () => {
  expect(accountsApiErrorMessage(409, "de", "An account with this email already exists.")).toBe(
    "Diese E-Mail-Adresse wird bereits von einem Konto verwendet.",
  );
  expect(accountsApiErrorMessage(409, "de", "Unrelated conflict")).toBe("Die Accounts-Änderung steht im Konflikt mit dem aktuellen Stand");
});

test("translated directory-scope refusals retain affected account names", () => {
  expect(
    accountsApiErrorMessage(
      409,
      "de",
      "Remove administrator authority through its owner before changing directory scope for: Alex (alex).",
      "ADMIN_REMOVE_FIRST",
    ),
  ).toBe(`${adminAuthorityErrorMessage("ADMIN_REMOVE_FIRST", "de")} Alex (alex).`);
});

test("explains POSIX failures in the request locale without exposing raw codes", () => {
  expect(accountsApiErrorMessage(409, "en", "setup_disabled", "setup_disabled")).toContain("disabled");
  expect(accountsApiErrorMessage(409, "de", "range_exhausted", "range_exhausted")).toContain("keine IDs mehr frei");
  expect(accountsApiErrorMessage(409, "de", "group_conflict", "group_conflict")).toContain("Namenskonflikt");
});

test("explains FreeIPA identity conflicts in the request locale", () => {
  const english = accountsApiMessages("en");
  expect(english.ipaIdentityConflict).toBe(IPA_IDENTITY_CONFLICT);
  expect(english.ipaActiveConflict).toBe(IPA_ACTIVE_CONFLICT);
  expect(english.ipaMissingConflict).toBe(IPA_MISSING_CONFLICT);
  expect(accountsApiErrorMessage(409, "de", IPA_MISSING_CONFLICT)).toContain("ursprüngliche FreeIPA-Konto fehlt");
  expect(accountsApiErrorMessage(409, "de-CH", english.ipaIdentityConflict)).toContain("Identität zu prüfen");
  expect(accountsApiErrorMessage(409, "de", english.ipaActiveConflict)).toContain("ist aktiv");
  expect(accountsApiErrorMessage(409, "en", english.ipaIdentityConflict)).toBe(english.ipaIdentityConflict);
});
