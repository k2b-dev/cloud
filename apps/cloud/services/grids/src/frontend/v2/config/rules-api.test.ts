import { expect, spyOn, test } from "bun:test";
import { rulesApi } from "./rules-api";
import { rulesMessages } from "./rules-messages";

test("retention refusals name the period reload action and retention permission in both locales", () => {
  for (const locale of ["de", "en"]) {
    const words = rulesMessages.resolve([locale]).t;
    expect(words.periodChanged).toContain(words.reloadPeriod);
    expect(words.periodChanged).not.toBe(words.changedMeanwhile);
    expect(words.periodChanged).toContain(locale === "de" ? "Frist oder Tabelle" : "period or table");
    expect(words.periodNeedsManage).toContain(locale === "de" ? "Aufbewahrung" : "retention");
    expect(words.periodNeedsManage).not.toBe(words.needsManage);
  }
});

test("rules storage quota refusal resolves to localized storage guidance", async () => {
  const fetch = spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({ code: "BASE_STORAGE_QUOTA" }, { status: 409 }));
  try {
    expect(await rulesApi.save("base", "entries", 7, {})).toEqual({ ok: false, reason: "storageQuota" });
    for (const locale of ["en", "de"]) {
      const words = rulesMessages.resolve([locale]).t;
      expect(words.storageQuota).not.toBe(words.changedMeanwhile);
      expect(words.storageQuota).toContain(locale === "de" ? "Cloud-Administration" : "Cloud administrator");
    }
  } finally {
    fetch.mockRestore();
  }
});

test("only a changed schema says that the table changed; another change in the way says to try again", async () => {
  const fetch = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ code: "CONFLICT" }, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ code: "CONFLICT", retryable: true }, { status: 409 }));
  try {
    expect(await rulesApi.save("base", "entries", 7, {})).toEqual({ ok: false, reason: "changedMeanwhile" });
    expect(await rulesApi.save("base", "entries", 7, {})).toEqual({ ok: false, reason: "failed" });
  } finally {
    fetch.mockRestore();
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

test("counts of records name one record in the singular and several in the plural, in both locales", () => {
  const one = { n: 1, count: "1", record: "Termin", table: "Termine" };
  const three = { n: 3, count: "3", record: "Termin", table: "Termine" };
  const de = rulesMessages.resolve(["de"]).t;
  expect([de.someFail(one), de.allMeet(one), de.keyRepeats(one), de.settingsFail(one)]).toEqual([
    "1 Termin erfüllt die Regel noch nicht.",
    "1 Termin erfüllt die Regel.",
    "1 Termin wiederholt diese Werte.",
    "1 Termin erfüllt diese Einstellungen nicht.",
  ]);
  expect([de.someFail(three), de.allMeet(three)]).toEqual([
    "3 Termine erfüllen die Regel noch nicht.",
    "Alle 3 Termine erfüllen die Regel.",
  ]);
  const en = rulesMessages.resolve(["en"]).t;
  expect([en.someFail(one), en.allMeet(one), en.keyRepeats(one), en.settingsFail(one)]).toEqual([
    "1 Termin does not meet the rule yet.",
    "1 Termin meets the rule.",
    "1 Termin repeats these values.",
    "1 Termin does not meet these settings.",
  ]);
  expect([en.someFail(three), en.allMeet(three)]).toEqual(["3 Termine do not meet the rule yet.", "All 3 Termine meet the rule."]);
});

test("a dry run aborted after the refusal's headers answers neither a refusal nor a result", async () => {
  const abort = new AbortController();
  // the base answers a refusal; the dry run is aborted once its headers are there, while its body is still to read
  const { preconnect } = globalThis.fetch;
  const fetch = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async () => {
        const response = Response.json({ code: "BAD_INPUT", message: "entries rule regel_2 repeats a field" }, { status: 400 });
        abort.abort();
        return response;
      },
      { preconnect },
    ),
  );
  try {
    await expect(rulesApi.preview("base", "entries", 7, {}, abort.signal)).rejects.toThrow();
    // an answer that comes in full before the abort still counts
    fetch.mockResolvedValueOnce(Response.json({ code: "BAD_INPUT", message: "entries rule regel_2 repeats a field" }, { status: 400 }));
    expect(await rulesApi.preview("base", "entries", 7, {}, new AbortController().signal)).toEqual({
      ok: false,
      reason: "refused",
      detail: { code: "BAD_INPUT", message: "entries rule regel_2 repeats a field" },
    });
  } finally {
    fetch.mockRestore();
  }
});
