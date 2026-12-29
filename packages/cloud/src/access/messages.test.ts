import { describe, expect, test } from "bun:test";
import { appAccessMessages } from "./app-access-messages";
import { accessMessages } from "./messages";

describe("accessMessages", () => {
  test("keeps both catalogs structurally complete", () => {
    expect(accessMessages.check()).toEqual([]);
  });

  test("the signed-in tier names people and explains separate machine grants", () => {
    const en = accessMessages.resolve(["en"]).t;
    const de = accessMessages.resolve(["de"]).t;
    expect(en.allUsers).toBe("All signed-in people");
    expect(de.allUsers).toBe("Alle angemeldeten Personen");
    expect(en.signedInPermission({ level: "view" })).toBe(
      "Everyone with an account may view, including guests. Service accounts need their own grant.",
    );
    expect(de.signedInPermission({ level: "ansehen" })).toBe(
      "Alle Personen mit Konto dürfen ansehen, auch Gäste. Dienstkonten brauchen ein eigenes Recht.",
    );
  });

  test("uses German for regional German locales", () => {
    const { t } = accessMessages.resolve(["de-CH"]);

    expect(t.view).toBe("Ansehen");
    expect(t.revokeConfirm({ name: "Website" })).toContain("sofort den Zugriff");
  });

  test("falls back to English for unsupported locales", () => {
    expect(accessMessages.resolve(["fr-FR"]).t.view).toBe("View");
  });
});

// A picker finds people, groups and service accounts by name; none of them is called an agent.
test("picker placeholders name service accounts, never agents", () => {
  for (const locale of ["en", "de"]) {
    const { t } = accessMessages.resolve([locale]);
    for (const text of [t.addAll, t.addService, appAccessMessages.resolve([locale]).t.add]) {
      expect(text).toContain(locale === "de" ? "Dienstkonto" : "service account");
      expect(text).not.toMatch(/agent/i);
    }
  }
});
