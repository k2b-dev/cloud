import { expect, test } from "bun:test";
import { safeObjectStoreFailure } from "../../_internal/object-store-config";
import { storageBucketCheck } from "./store";

test("stored failures use bounded fixed messages and never echo server-controlled text", () => {
  expect(safeObjectStoreFailure({ code: "AccessDenied", message: "secret-key https://host/?signature=secret" })).toEqual({
    code: "403",
    message: "The object store denied access.",
    connection: false,
  });
  expect(safeObjectStoreFailure({ code: "secret".repeat(1000), message: "secret" })).toEqual({
    code: "storage_request_failed",
    message: "The object store request failed.",
    connection: false,
  });
});

test("a check describes only its exact effective signature", () => {
  const check = {
    bucket_id: "default",
    signature: "one",
    ok: true,
    step: null,
    checked_at: "2026-11-10T10:00:00Z",
    code: null,
    message: null,
  };
  expect(storageBucketCheck(check, "one")).toEqual({
    state: "ok",
    step: null,
    checkedAt: "2026-11-10T10:00:00.000Z",
    code: null,
    message: null,
  });
  expect(storageBucketCheck(check, "two")).toEqual({ state: "untested", step: null, checkedAt: null, code: null, message: null });
  expect(storageBucketCheck(undefined, "one").state).toBe("untested");
  expect(storageBucketCheck({ ...check, ok: false, step: "write" }, "one").state).toBe("failed");
});
