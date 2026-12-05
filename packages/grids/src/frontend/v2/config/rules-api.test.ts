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
