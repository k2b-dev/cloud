import { sql } from "@k2b/cloud";
import { useTestSettings } from "@k2b/cloud/services/settings/settings.test-fixture";
import type { Entry } from "../contracts";
import { type Caller, send } from "./storages.test-fixture";

/**
 * Connects the object storage of the tests, and lifts the limit for requests per second, which one person of a test
 * reaches on a fast machine. Call it first in a suite that stores files.
 */
export const useObjectStorage = (settings: Record<string, unknown> = {}) =>
  useTestSettings({
    "storage.endpoint": process.env.CLOUD_TEST_S3_ENDPOINT,
    "storage.region": process.env.CLOUD_TEST_S3_REGION,
    "storage.bucket": process.env.CLOUD_TEST_S3_BUCKET,
    "storage.access_key_id": process.env.CLOUD_TEST_S3_ACCESS_KEY_ID,
    "storage.secret_access_key": process.env.CLOUD_TEST_S3_SECRET_ACCESS_KEY,
    "storage.max_object_bytes": 32 * 1024 ** 2,
    "storage.deleted_object_retention_days": 30,
    "security.rate_limit_per_second": 100_000,
    ...settings,
  });

const done = async (answer: ReturnType<typeof send>, status: number): Promise<Entry> => {
  const { status: got, body } = await answer;
  if (got !== status) throw new Error(`Expected ${status}, got ${got}: ${JSON.stringify(body)}`);
  return body;
};
export const bytesOf = (content: string | Uint8Array) => (typeof content === "string" ? new TextEncoder().encode(content) : content);

export const createFolder = (caller: Caller, folderId: string, name: string) =>
  done(send(caller, "POST", `/entries/${folderId}/folders`, { name }), 201);
export const createFile = (caller: Caller, folderId: string, name: string, content: string | Uint8Array = "content") =>
  done(send(caller, "POST", `/entries/${folderId}/files?name=${encodeURIComponent(name)}`, bytesOf(content)), 201);
export const replaceFile = (caller: Caller, file: Entry, content: string | Uint8Array) =>
  done(send(caller, "PUT", `/entries/${file.id}/content?version=${file.version?.id}`, bytesOf(content)), 200);
export const changeEntry = (caller: Caller, id: string, change: { name?: string; folderId?: string }) =>
  done(send(caller, "PATCH", `/entries/${id}`, change), 200);
export const copyEntry = (caller: Caller, id: string, input: { folderId: string; name?: string }) =>
  done(send(caller, "POST", `/entries/${id}/copy`, input), 201);
export const namesIn = async (caller: Caller, folderId: string): Promise<string[]> => {
  const { status, body } = await send(caller, "GET", `/entries/${folderId}/children?limit=200`);
  if (status !== 200) throw new Error(`Listing failed: ${JSON.stringify(body)}`);
  return body.items.map((entry: Entry) => entry.name);
};

/**
 * What must be true of every tree at any time: each entry is reached from the top folder of its storage, exactly once
 * and in that storage. Returns the problems it finds, so that a test can expect none.
 */
export const brokenEntries = async (storageIds: readonly string[]) => [
  ...(await sql<{ id: string; problem: string }[]>`
    WITH RECURSIVE reached AS (
      SELECT id, storage_id, 0 AS level FROM files.entries WHERE id = ANY(${sql.array([...storageIds], "uuid")}::uuid[])
      UNION ALL
      SELECT child.id, child.storage_id, reached.level + 1 FROM reached JOIN files.entries child ON child.parent_id = reached.id
      WHERE reached.level < 200
    )
    SELECT entry.id, 'not reached' AS problem FROM files.entries entry
    WHERE entry.storage_id = ANY(${sql.array([...storageIds], "uuid")}::uuid[]) AND NOT EXISTS (SELECT 1 FROM reached WHERE reached.id = entry.id)
    UNION ALL SELECT id, 'reached more than once' FROM reached GROUP BY id HAVING COUNT(*) > 1
    UNION ALL SELECT id, 'too deep' FROM reached WHERE level > 100
    UNION ALL SELECT child.id, 'in another storage than its folder' FROM files.entries child JOIN files.entries folder ON folder.id = child.parent_id
      WHERE child.storage_id <> folder.storage_id
    UNION ALL SELECT child.id, 'in a file' FROM files.entries child JOIN files.entries folder ON folder.id = child.parent_id
      WHERE folder.version_id IS NOT NULL AND child.storage_id = ANY(${sql.array([...storageIds], "uuid")}::uuid[])`),
];
