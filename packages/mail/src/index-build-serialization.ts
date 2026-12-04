import { lazySync } from "@k2b/cloud";

// Concurrent partial/expression builds can wait on snapshots of builds on other Mail tables.
// Share the platform mutex and resource across startup, maintenance, UNIQUE replacements and BM25 repair.
export const MAIL_INDEX_SERIALIZATION_KEY = "mail:indexes";
export const INDEX_BUILD_LEASE_MS = 60_000;
export const indexBuildMutex = lazySync((sync) =>
  sync.mutex({ id: "cloud:concurrent-index-build", ttlMs: INDEX_BUILD_LEASE_MS, retry: { maxAttempts: 1 } }),
);
