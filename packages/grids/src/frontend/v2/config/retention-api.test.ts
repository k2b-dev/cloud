import { expect, spyOn, test } from "bun:test";
import { retentionApi } from "./retention-api";

const input = { tableId: "00000000-0000-4000-8000-000000000001", revision: 1, minimumDays: 30 };

for (const status of [400, 403, 404, 409])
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

test("only Grids' own UNAVAILABLE response makes a 503 a definite refusal", async () => {
  const fetch = spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({ code: "UNAVAILABLE" }, { status: 503 }));
  try {
    expect(await retentionApi.save("base", "entries", input)).toEqual({ ok: false, reason: "refused" });
  } finally {
    fetch.mockRestore();
  }
});

for (const body of [{}, { code: "upstream_connection_closed" }, { code: "app_unavailable" }, null, "UNAVAILABLE"])
  test(`a 503 with ${JSON.stringify(body)} leaves the save outcome unknown`, async () => {
    const fetch = spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json(body, { status: 503 }));
    try {
      expect(await retentionApi.save("base", "entries", input)).toEqual({ ok: false, reason: "failed" });
    } finally {
      fetch.mockRestore();
    }
  });

for (const status of [502, 504])
  test(`a ${status} leaves the outcome unknown even with an UNAVAILABLE body`, async () => {
    const fetch = spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({ code: "UNAVAILABLE" }, { status }));
    try {
      expect(await retentionApi.save("base", "entries", input)).toEqual({ ok: false, reason: "failed" });
    } finally {
      fetch.mockRestore();
    }
  });

test("an unreadable 503 body leaves the save outcome unknown", async () => {
  const fetch = spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response("Unavailable", { status: 503 }));
  try {
    expect(await retentionApi.save("base", "entries", input)).toEqual({ ok: false, reason: "failed" });
  } finally {
    fetch.mockRestore();
  }
});

test("a retryable access conflict is a neutral refusal rather than a changed period", async () => {
  const fetch = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ code: "CONFLICT", retryable: true }, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ code: "CONFLICT", retryable: false }, { status: 409 }));
  try {
    expect(await retentionApi.save("base", "entries", input)).toEqual({ ok: false, reason: "refused" });
    expect(await retentionApi.save("base", "entries", input)).toEqual({ ok: false, reason: "changedMeanwhile" });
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
