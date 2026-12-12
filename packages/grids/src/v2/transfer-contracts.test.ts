import { expect, test } from "bun:test";
import { exportFileName, type TransferCheck, TransferCheckSchema, TransferErrorCodeSchema, transferErrorCode } from "./transfer-contracts";

test("import checks validate bounded counters, structured sum failures and retained legacy results", () => {
  expect(TransferCheckSchema.parse({ code: "readable", state: "done", records: 2001 })).toEqual({
    code: "readable",
    state: "done",
    records: 2001,
  });
  expect(TransferCheckSchema.safeParse({ code: "readable", state: "done" }).success).toBe(true);
  expect(TransferCheckSchema.parse({ code: "readable", state: "done", tables: 12, records: 3400 })).toEqual({
    code: "readable",
    state: "done",
    tables: 12,
    records: 3400,
  });
  expect(TransferCheckSchema.parse({ code: "readable", state: "done", tables: 0, records: 0 })).toEqual({
    code: "readable",
    state: "done",
    tables: 0,
    records: 0,
  });
  for (const tables of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1])
    expect(TransferCheckSchema.safeParse({ code: "readable", state: "done", tables }).success).toBe(false);
  expect(TransferCheckSchema.safeParse({ code: "search", state: "running", done: 1000, total: 2001 }).success).toBe(true);
  for (const done of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1])
    expect(TransferCheckSchema.safeParse({ code: "search", state: "running", done, total: 2001 }).success).toBe(false);
  const mismatch = { code: "sum-mismatch", state: "failed", record: "sale/1", field: "total", list: "lines" } satisfies TransferCheck;
  expect(TransferCheckSchema.parse(mismatch)).toEqual(mismatch);
  expect(TransferCheckSchema.safeParse({ ...mismatch, list: undefined }).success).toBe(false);
});

test("public errors are a finite code set and never an exception message", () => {
  for (const code of TransferErrorCodeSchema.options) expect(transferErrorCode(code)).toBe(code);
  for (const value of ["Incomplete upload.", "storage_private", "", undefined, new Error("private")])
    expect(transferErrorCode(value)).toBe("transfer_failed");
});

test("rsql_limit uses the public storage budget code", () => {
  expect(transferErrorCode("rsql_limit")).toBe("too_large");
});

test("fts_purge_disabled uses the public protection code", () => {
  expect(transferErrorCode("fts_purge_disabled")).toBe("fts_protection_unavailable");
});

test("exports use a safe lowercase slug and the UTC creation day", () => {
  expect(exportFileName("Werkstatt", "2026-11-30T09:00:00Z")).toBe("werkstatt-2026-11-30.sqlite");
  expect(exportFileName("Küche / März", "2026-12-01T00:30:00+02:00")).toBe("kuche-marz-2026-11-30.sqlite");
  expect(exportFileName("🛠", "2026-11-30T09:00:00Z")).toBe("base-2026-11-30.sqlite");
});
