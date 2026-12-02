import { createHash } from "node:crypto";
import { getProcessApplicationId } from "../_internal/process-identity";
import { sql } from "../runtime/clients";

export function rsqlApplicationId(): string {
  const appId = getProcessApplicationId();
  if (!appId) throw new Error("Start the application before using RSQL.");
  return appId;
}

/** Hash the object key to stay within RSQL's 64-character namespace contract. */
export const rsqlNamespaceName = (appId: string, objectId: string): string => {
  if (!objectId) throw new TypeError("RSQL object keys must be nonempty.");
  const owner = createHash("sha256").update(appId).digest("hex").slice(0, 32);
  const object = createHash("sha256").update(objectId).digest("hex").slice(0, 27);
  return `app_${owner}_${object}`;
};

/** Legacy aliases and placement are private platform data, never caller-supplied paths. */
const MAX_PLACEMENTS = 256;
const placements = new Map<string, { namespace: string; serverUrl: string }>();
const placementKey = (appId: string, objectId: string) => JSON.stringify([appId, objectId]);

export const forgetRsqlNamespace = (appId: string, objectId: string) => placements.delete(placementKey(appId, objectId));

/**
 * Runs one placement statement within `signal`: an abort cancels it, also while it waits for a connection or a lock,
 * and the promise settles with that cancellation before the caller goes on.
 */
export async function withinSignal<T>(query: PromiseLike<T> & { cancel(): unknown }, signal?: AbortSignal): Promise<T> {
  if (!signal) return await query;
  // A query runs once awaited: one that never starts needs no cancel.
  signal.throwIfAborted();
  // Bun's cancel() answers with the cancelled query, which rejects; the await below reports that rejection.
  const cancel = () => void Promise.resolve(query.cancel()).catch(() => {});
  signal.addEventListener("abort", cancel, { once: true });
  try {
    return await query;
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

export async function resolveRsqlNamespace(appId: string, objectId: string, serverUrl: string, signal?: AbortSignal) {
  const name = rsqlNamespaceName(appId, objectId);
  const key = placementKey(appId, objectId);
  const cached = placements.get(key);
  if (cached) {
    placements.delete(key);
    if (cached.serverUrl === serverUrl) {
      placements.set(key, cached);
      return cached.namespace;
    }
  }
  const [row] = await withinSignal(
    sql<{ namespace: string; server_url: string }[]>`
      SELECT namespace,server_url FROM rsql.namespaces WHERE app_id=${appId} AND object_id=${objectId}`,
    signal,
  );
  if (row && row.server_url !== serverUrl) throw new Error("rsql_unavailable");
  if (row) {
    placements.set(key, { namespace: row.namespace, serverUrl: row.server_url });
    if (placements.size > MAX_PLACEMENTS) {
      const oldest = placements.keys().next().value;
      if (oldest !== undefined) placements.delete(oldest);
    }
  }
  return row?.namespace ?? name;
}

/** The first string after every string that starts with `prefix`, in code point order; null when none is. */
const prefixEnd = (prefix: string): string | null => {
  const points = [...prefix];
  while (points.length) {
    const last = points.pop()!.codePointAt(0)!;
    if (last === 0x10ffff) continue;
    // Surrogates are no characters; the next one after them is U+E000.
    return points.join("") + String.fromCodePoint(last + 1 === 0xd800 ? 0xe000 : last + 1);
  }
  return null;
};

/**
 * One page of an app's placed objects under a literal prefix. Ids compare as bytes (`COLLATE "C"`, code point order
 * in UTF-8) in the bounds, the order and the index `namespaces_app_object_c`, so the index bounds the scan to the
 * prefix's range under any database collation.
 */
export const placedObjectsQuery = (appId: string, prefix: string, after: string, limit: number) => {
  const end = prefixEnd(prefix);
  return end === null
    ? sql<{ object_id: string }[]>`SELECT object_id FROM rsql.namespaces
        WHERE app_id=${appId} AND object_id COLLATE "C" >= ${prefix} AND object_id COLLATE "C" > ${after}
          AND starts_with(object_id, ${prefix})
        ORDER BY object_id COLLATE "C" LIMIT ${limit}`
    : sql<{ object_id: string }[]>`SELECT object_id FROM rsql.namespaces
        WHERE app_id=${appId} AND object_id COLLATE "C" >= ${prefix} AND object_id COLLATE "C" < ${end}
          AND object_id COLLATE "C" > ${after} AND starts_with(object_id, ${prefix})
        ORDER BY object_id COLLATE "C" LIMIT ${limit}`;
};
