import { expect, spyOn, test } from "bun:test";
import { rulesApi } from "./rules-api";
import { rulesMessages } from "./rules-messages";

test("retention refusals name the period reload action and retention permission in both locales", () => {
  for (const locale of ["de", "en"]) {
    const words = rulesMessages.resolve([locale]).t;
    expect(words.periodChanged).toContain(words.reloadPeriod);
    expect(words.periodChanged).not.toBe(words.changedMeanwhile);
    expect(words.periodNeedsManage).toContain(locale === "de" ? "Aufbewahrung" : "retention");
    expect(words.periodNeedsManage).not.toBe(words.needsManage);
  }
});

test("rules capacity refusal resolves to administrator guidance in both locales", async () => {
  const fetch = spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({ code: "BASE_BACKUP_CAPACITY" }, { status: 409 }));
  try {
    expect(await rulesApi.save("base", "entries", 7, {})).toEqual({ ok: false, reason: "backupCapacity" });
    for (const locale of ["en", "de"]) {
      const words = rulesMessages.resolve([locale]).t;
      expect(words.backupCapacity).not.toBe(words.changedMeanwhile);
      expect(words.backupCapacity).toContain(locale === "de" ? "Cloud-Administration" : "Cloud administrator");
    }
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally {
    fetch.mockRestore();
  }
});
