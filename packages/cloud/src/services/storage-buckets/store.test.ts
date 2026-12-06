import { expect, spyOn, test } from "bun:test";
import { S3Client } from "bun";
import { useUnitClients } from "../../../../../scripts/fixtures/unit-clients";
import * as objectStoreConfig from "../../_internal/object-store-config";
import { safeObjectStoreFailure } from "../../_internal/object-store-config";
import { sql } from "../../runtime/clients";
import { audit } from "../audit";
import { storageBucketCheck, storageBucketStore } from "./store";

useUnitClients();

test.each(["failed", "completed"])(
  "a cancelled %s connection check preserves its previous result and emits no test audit",
  async (result) => {
    const controller = new AbortController();
    const reason = new DOMException("Request closed", "AbortError");
    const config = {
      endpoint: "http://127.0.0.1:1",
      region: "test",
      bucket: "test-bucket",
      access_key_id: "fixture",
      secret_access_key: "fixture",
      max_object_bytes: 32,
    };
    const backend = spyOn(objectStoreConfig, "objectStoreBackend").mockResolvedValue({
      client: new S3Client({
        endpoint: config.endpoint,
        region: config.region,
        bucket: config.bucket,
        accessKeyId: config.access_key_id,
        secretAccessKey: config.secret_access_key,
      }),
      limit: config.max_object_bytes,
      signature: "fixture",
      config,
    });
    const probe = spyOn(objectStoreConfig, "testObjectStoreBackend").mockImplementation(async () => {
      controller.abort(reason);
      if (result === "failed") throw new objectStoreConfig.ObjectStoreConnectionError("Request cancelled", "list");
    });
    const begin = spyOn(sql, "begin").mockRejectedValue(new Error("Cancelled checks must not persist"));
    const record = spyOn(audit, "record");
    try {
      await expect(
        storageBucketStore.test("default", { actor: { userId: "00000000-0000-4000-8000-000000000003" } }, controller.signal),
      ).rejects.toBe(reason);
      expect(begin).not.toHaveBeenCalled();
      expect(record).not.toHaveBeenCalled();
    } finally {
      for (const spy of [record, begin, probe, backend]) spy.mockRestore();
    }
  },
);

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
