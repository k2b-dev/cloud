import { lazySync } from "@k2b/cloud";
import { CONCURRENT_INDEX_BUILD_MUTEX_OPTIONS } from "@k2b/cloud/services/concurrent-index";

// Concurrent partial/expression builds can wait on snapshots of builds on other Mail tables.
// Share the platform mutex and resource across startup, maintenance, UNIQUE replacements and BM25 repair.
export const MAIL_INDEX_SERIALIZATION_KEY = "mail:indexes";
export const indexBuildMutex = lazySync((sync) => sync.mutex(CONCURRENT_INDEX_BUILD_MUTEX_OPTIONS));
