import { expect, test } from "bun:test";
import { ObjectWriteError } from "@k2b/cloud";
import { storageConfigurationCode } from "./menu-images";

test("only configuration codes count as a missing object store, never a failed write", () => {
  for (const code of ["storage_not_configured", "storage_unreadable", "storage_bucket_unknown"] as const)
    expect(storageConfigurationCode(Object.assign(new Error("configuration"), { code }))).toBe(code);
  // A write that failed or was aborted may have written the object, so its cleanup row must stay.
  for (const outcome of ["unknown", "not_written"] as const)
    for (const code of ["storage_write_failed", "storage_write_aborted", "storage_write_too_large"] as const)
      expect(storageConfigurationCode(new ObjectWriteError(outcome, code, {}))).toBeNull();
  expect(storageConfigurationCode(new Error("network"))).toBeNull();
});
