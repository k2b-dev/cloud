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
export async function resolveRsqlNamespace(appId: string, objectId: string, serverUrl: string) {
  const name = rsqlNamespaceName(appId, objectId);
  const [row] = await sql<{ namespace: string; server_url: string }[]>`
    SELECT namespace,server_url FROM rsql.namespaces WHERE app_id=${appId} AND object_id=${objectId}`;
  if (row && row.server_url !== serverUrl) throw new Error("rsql_unavailable");
  return row?.namespace ?? name;
}
