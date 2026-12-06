import { expect, spyOn, test } from "bun:test";
import { retentionApi } from "./retention-api";

const input = { tableId: "00000000-0000-4000-8000-000000000001", revision: 1, minimumDays: 30 };

for (const status of [400, 403, 404, 409, 503])
  test(`a ${status} policy response is a definite refusal`, async () => {
    const fetch = spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({}, { status }));
    try {
      expect(await retentionApi.save("base", "entries", input)).toEqual({
        ok: false,
        reason: status === 403 ? "needsManage" : status === 409 ? "changedMeanwhile" : "refused",
      });
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally {
      fetch.mockRestore();
    }
  });

test("an unexpected response or lost answer leaves the policy outcome unknown", async () => {
  const fetch = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({}, { status: 500 }))
    .mockRejectedValueOnce(new TypeError("Connection lost"));
  try {
    expect(await retentionApi.save("base", "entries", input)).toEqual({ ok: false, reason: "failed" });
    expect(await retentionApi.save("base", "entries", input)).toEqual({ ok: false, reason: "failed" });
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    fetch.mockRestore();
  }
});
