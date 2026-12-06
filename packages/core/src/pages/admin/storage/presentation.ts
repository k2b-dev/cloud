import type { AdminStorageBucket, StorageBucketCheckStep } from "@k2b/cloud/contracts/storage-buckets";
import type { StorageAreaMessages } from "./messages";

export const STORAGE_AREA_HREF = "/admin/storage";

/** The area's address with a bucket open; `new` opens the form for a new one. */
export const storageBucketHref = (id: string): string => `${STORAGE_AREA_HREF}?bucket=${encodeURIComponent(id)}`;

/** The address of a bucket's form. */
export const storageBucketEditHref = (id: string): string => `${storageBucketHref(id)}&edit=1`;

export type StorageBucketState = "ok" | "failed" | "untested" | "removed";

export const storageBucketState = (bucket: AdminStorageBucket): StorageBucketState => (bucket.removedAt ? "removed" : bucket.check.state);

export const storageStepLabel = (t: StorageAreaMessages, step: StorageBucketCheckStep | null): string =>
  step === "write" ? t.writeStep : step === "read" ? t.readStep : step === "delete" ? t.deleteStep : t.configStep;

/** A failed test at its row, by the step it stopped at: "Schreiben fehlgeschlagen". */
export const storageFailedLabel = (t: StorageAreaMessages, step: StorageBucketCheckStep | null): string =>
  step === "write" ? t.failedWrite : step === "read" ? t.failedRead : step === "delete" ? t.failedDelete : t.failedConfig;

/** The administrator's name for a bucket; the default bucket is named in the reader's language. */
export const storageBucketName = (t: StorageAreaMessages, bucket: Pick<AdminStorageBucket, "isDefault" | "name">): string =>
  bucket.isDefault ? t.defaultName : bucket.name;

/**
 * The endpoint's host for a list line. Administrators type the endpoint, so it is parsed, never matched with a
 * regular expression; an invalid one shows as typed, cut at a sane length.
 */
export const storageEndpointHost = (endpoint: string | null): string => {
  if (!endpoint) return "";
  return URL.parse(endpoint)?.host || endpoint.slice(0, 80);
};

/**
 * Where a bucket lives. A bucket like Default uses the default bucket's server. `short`: the list's "host · bucket";
 * otherwise the detail's whole endpoint.
 */
export const storageBucketServer = (
  t: StorageAreaMessages,
  bucket: AdminStorageBucket,
  base: AdminStorageBucket | undefined,
  short = false,
): string => {
  const endpoint = bucket.access === "inherit" ? (base?.endpoint ?? null) : bucket.endpoint;
  if (!short) return bucket.access === "inherit" ? [endpoint, t.likeDefault].filter(Boolean).join(" · ") : (endpoint ?? "");
  return [storageEndpointHost(endpoint), bucket.bucket].filter(Boolean).join(" · ");
};

/** Whose keys a bucket uses; the detail also says whether own keys are stored. */
export const storageKeysLabel = (t: StorageAreaMessages, bucket: AdminStorageBucket, detail: boolean): string => {
  if (bucket.access === "inherit") return t.keysInherit;
  if (!detail) return t.keysOwn;
  return `${t.keysOwn} · ${bucket.hasCredentials ? t.keysStored : t.keysMissing}`;
};
