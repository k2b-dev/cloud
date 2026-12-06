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
  step === "connect"
    ? t.connectStep
    : step === "list"
      ? t.listStep
      : step === "write"
        ? t.writeStep
        : step === "read"
          ? t.readStep
          : step === "delete"
            ? t.deleteStep
            : t.configStep;

export const storageFailureAdvice = (t: StorageAreaMessages, step: StorageBucketCheckStep | null): string =>
  step === "connect"
    ? t.connectAdvice
    : step === "list"
      ? t.listAdvice
      : step === "write"
        ? t.writeAdvice
        : step === "read"
          ? t.readAdvice
          : step === "delete"
            ? t.deleteAdvice
            : t.configAdvice;

/** Localize the fixed server diagnostic; never introduce untrusted provider text into the band. */
export const storageFailureCause = (t: StorageAreaMessages, code: string | null): string =>
  code === "403"
    ? t.causeDenied
    : code === "404"
      ? t.causeMissing
      : code === "connection_refused" || code === "host_not_found" || code === "timeout"
        ? t.causeConnection
        : code === "storage_not_configured" || code === "storage_unreadable"
          ? t.causeConfig
          : t.causeRequest;

/** More than one application may share a package. Keep every name in runtime order. */
export const storagePackageNames = (apps: readonly { id: string; package?: string; name: string }[]): Record<string, string> => {
  const names = new Map<string, Set<string>>();
  for (const app of apps) {
    const key = app.package ?? app.id;
    const group = names.get(key) ?? new Set<string>();
    group.add(app.name);
    names.set(key, group);
  }
  return Object.fromEntries([...names].map(([key, group]) => [key, [...group].join(", ")]));
};

export const storagePackageLabel = (names: Record<string, string>, name: string): string =>
  Object.hasOwn(names, name) ? names[name]! : name;

/** A failed test at its row, by the step it stopped at: "Schreiben fehlgeschlagen". */
export const storageFailedLabel = (t: StorageAreaMessages, step: StorageBucketCheckStep | null): string =>
  step === "connect"
    ? t.failedConnect
    : step === "list"
      ? t.failedList
      : step === "write"
        ? t.failedWrite
        : step === "read"
          ? t.failedRead
          : step === "delete"
            ? t.failedDelete
            : t.failedConfig;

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
