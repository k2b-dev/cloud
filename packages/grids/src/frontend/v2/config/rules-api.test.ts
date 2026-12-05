import { expect, spyOn, test } from "bun:test";
import { rulesApi } from "./rules-api";
import { rulesMessages } from "./rules-messages";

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
