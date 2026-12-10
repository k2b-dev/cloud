import { createRsqlClient, type RsqlResult } from "@k2b/rsql";
import { z } from "zod";
import { sql } from "../runtime/clients";
import { parseNetworkAllowlistEnv } from "../shared/network-address";
import { createAllowedNetworkFetch } from "./allowed-network-fetch";
import { RsqlImportLimitError, readRsqlImportResult, rsqlImportBody } from "./rsql-import";
import { forgetRsqlNamespace, placedObjectsQuery, resolveRsqlNamespace, rsqlApplicationId, withinSignal } from "./rsql-namespace";
import { bulkRead } from "./settings/store";

type ConnectionConfig = { url: string; token: string; allowedTargets: string[] };
export type RsqlBudgets = { statementMs: number; resultBytes: number; exportMs: number };
export type RsqlRequestOptions = { signal?: AbortSignal };
/** FTS overwriting must be enabled before protected contents are first written or deleted. */
export type RsqlStorageOptions = { ftsSecureDelete: boolean };

/** The server must confirm protection before the application writes any protected content. */
export class RsqlCapabilityError extends Error {
  readonly code = "rsql_fts_unsupported";
  constructor() {
    super("RSQL 1.3.0 or later must confirm FTS storage protection.");
  }
}

/**
 * Classify namespace lifecycle results (create, duplicate, import, delete).
 * This is not a query retry policy: a query timeout can need a cheaper query or a larger budget.
 */
export function rsqlFailure(result: RsqlResult<unknown>): "exists" | "retryable" | null {
  if (result.ok) return null;
  const { error, message } = result.error;
  if (error === "database_busy" || error === "sql_timeout") return "retryable";
  // RSQL 1.2.1 shares the conflict code between reservations and existing names.
  if (result.status !== 409 || error !== "conflict") return null;
  if (message === "namespace already exists") return "exists";
  if (message === "namespace name is busy; retry shortly" || message === "namespace was recreated during import; retry the upload")
    return "retryable";
  return null;
}

export class RsqlTransportError extends Error {
  constructor(readonly code: "rsql_unavailable" | "rsql_timeout" | "rsql_limit") {
    super(code);
  }
}
async function readConfig(): Promise<ConnectionConfig> {
  try {
    const values = await bulkRead(["rsql.url", "rsql.api_token", "rsql.allowed_targets"], { strict: true });
    const parsed = z.object({ url: z.string().url(), token: z.string().min(1), allowedTargets: z.array(z.string()) }).parse({
      url: values.get("rsql.url"),
      token: values.get("rsql.api_token"),
      allowedTargets: values.get("rsql.allowed_targets"),
    });
    return { ...parsed, url: new URL(parsed.url).toString().replace(/\/+$/, "") };
  } catch {
    throw new RsqlTransportError("rsql_unavailable");
  }
}

function createConnection(config: ConnectionConfig, budgets: RsqlBudgets, appId: string) {
  const request = createAllowedNetworkFetch(parseNetworkAllowlistEnv("rsql.allowed_targets", config.allowedTargets));
  const basePath = new URL(config.url).pathname.replace(/\/+$/, "");
  const fetchFor = (signal?: AbortSignal) =>
    Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = new URL(String(input)).pathname.slice(basePath.length);
        const exporting = /^\/v1\/namespaces\/[^/]+\/export$/.test(path) || /^\/v1\/[^/]+\/tables\/[^/]+\/export$/.test(path);
        const importing = /^\/v1\/namespaces\/[^/]+\/import$/.test(path);
        const timeout = AbortSignal.timeout(exporting || importing ? budgets.exportMs : budgets.statementMs);
        try {
          const response = await request(input, {
            ...init,
            redirect: "error",
            signal: AbortSignal.any([timeout, ...[signal, init?.signal].filter((signal): signal is AbortSignal => !!signal)]),
          });
          if (!response.body || (response.ok && exporting)) return response;
          const reader = response.body.getReader();
          const chunks: Uint8Array[] = [];
          let bytes = 0;
          try {
            while (true) {
              const chunk = await reader.read();
              if (chunk.done) break;
              bytes += chunk.value.byteLength;
              if (bytes > budgets.resultBytes) throw new RsqlTransportError("rsql_limit");
              chunks.push(chunk.value);
            }
          } finally {
            await reader.cancel().catch(() => {});
            reader.releaseLock();
          }
          return new Response(Buffer.concat(chunks), { status: response.status, headers: response.headers });
        } catch (error) {
          if (error instanceof RsqlImportLimitError) throw new RsqlTransportError("rsql_limit");
          if (error instanceof RsqlTransportError) throw error;
          const expired =
            timeout.aborted || (signal?.aborted && signal.reason instanceof DOMException && signal.reason.name === "TimeoutError");
          throw new RsqlTransportError(expired ? "rsql_timeout" : "rsql_unavailable");
        }
      },
      { preconnect: () => {} },
    );
  const clientFor = (signal?: AbortSignal) => createRsqlClient({ url: config.url, token: config.token, fetch: fetchFor(signal) });
  const sharedClient = clientFor();
  return {
    serverUrl: config.url,
    async database(objectId: string, options: RsqlRequestOptions = {}) {
      const client = options.signal ? clientFor(options.signal) : sharedClient;
      let namespace: string;
      try {
        namespace = await resolveRsqlNamespace(appId, objectId, config.url, options.signal);
      } catch {
        throw new RsqlTransportError("rsql_unavailable");
      }
      const configuration = (bytes: number, timeoutMs: number, storage: RsqlStorageOptions) => {
        if (typeof storage?.ftsSecureDelete !== "boolean") throw new TypeError("Choose FTS storage protection explicitly.");
        if (
          !Number.isSafeInteger(bytes) ||
          bytes <= 0 ||
          !Number.isSafeInteger(timeoutMs) ||
          timeoutMs <= 0 ||
          timeoutMs > budgets.statementMs
        )
          throw new TypeError("RSQL storage and query budgets must be positive and fit the connection deadline.");
        return {
          journal_mode: "wal",
          busy_timeout: Math.min(timeoutMs, 5000),
          query_timeout: timeoutMs,
          max_db_size: bytes,
          foreign_keys: true,
          fts_secure_delete: storage.ftsSecureDelete,
        };
      };
      /** Records where an object lives before its namespace exists, and rechecks it after a concurrent intent. */
      const place = async (id: string, physical: string) => {
        try {
          await sql`INSERT INTO rsql.namespaces(app_id,object_id,namespace,server_url) VALUES(${appId},${id},${physical},${config.url})
          ON CONFLICT(app_id,object_id) DO NOTHING`;
          forgetRsqlNamespace(appId, id);
          if ((await resolveRsqlNamespace(appId, id, config.url)) !== physical) throw new RsqlTransportError("rsql_unavailable");
        } catch {
          throw new RsqlTransportError("rsql_unavailable");
        }
      };
      const { name, query, tables, table, changelog, overview, purge } = client.ns(namespace);
      return {
        name,
        query,
        tables,
        table,
        changelog,
        overview,
        purge,
        async create(bytes: number, timeoutMs: number, storage: RsqlStorageOptions = { ftsSecureDelete: false }) {
          const settings = configuration(bytes, timeoutMs, storage);
          await place(objectId, namespace);
          const result = await client.namespaces.create({ name: namespace, config: settings });
          if (result.ok && storage.ftsSecureDelete && result.data.config?.fts_secure_delete !== true) throw new RsqlCapabilityError();
          return result;
        },
        /** Copies this database into a new object of the same app, for example a backup; the target must not exist yet. */
        async duplicate(targetObjectId: string) {
          let target: string;
          try {
            target = await resolveRsqlNamespace(appId, targetObjectId, config.url);
          } catch {
            throw new RsqlTransportError("rsql_unavailable");
          }
          await place(targetObjectId, target);
          return client.namespaces.duplicate(namespace, target);
        },
        async configure(bytes: number, timeoutMs: number, storage?: RsqlStorageOptions) {
          const settings = configuration(bytes, timeoutMs, storage ?? { ftsSecureDelete: false });
          if (storage == null) {
            const current = await client.namespaces.get(namespace);
            if (!current.ok) return current;
            settings.fts_secure_delete = current.data.config?.fts_secure_delete === true;
          }
          return client.namespaces.update(namespace, settings);
        },
        export: () => client.namespaces.exportDb(namespace),
        /** Streams a replacement into this app's existing object, bounded by its storage quota and this handle's signal. */
        async import(source: ReadableStream<Uint8Array>): Promise<RsqlResult<{ imported: boolean; type: string }>> {
          try {
            const current = await overview.get();
            if (!current.ok) {
              await source.cancel().catch(() => {});
              return current;
            }
            const upload = rsqlImportBody(source, current.data.storage.quota_bytes);
            const response = await fetchFor(options.signal)(`${config.url}/v1/namespaces/${encodeURIComponent(namespace)}/import`, {
              method: "POST",
              headers: { Authorization: `Bearer ${config.token}`, "Content-Type": upload.contentType },
              body: upload.body,
            });
            const result = await readRsqlImportResult(response);
            if (!result) throw new RsqlTransportError("rsql_unavailable");
            return result;
          } finally {
            // Preflight can fail before the transport owns the stream (missing quota, settings, or cancellation).
            if (!source.locked) await source.cancel().catch(() => {});
          }
        },
        async remove() {
          const result = await client.namespaces.delete(namespace);
          if (result.ok || (result.status === 404 && result.error.error === "namespace_not_found")) {
            try {
              await withinSignal(
                sql`DELETE FROM rsql.namespaces WHERE app_id=${appId} AND object_id=${objectId} AND namespace=${namespace}`,
                options.signal,
              );
              forgetRsqlNamespace(appId, objectId);
            } catch {
              throw new RsqlTransportError("rsql_unavailable");
            }
          }
          return result;
        },
      };
    },
  };
}

export type RsqlConnection = ReturnType<typeof createConnection>;

function createHandle(appId: string, budgets: RsqlBudgets) {
  let current: { fingerprint: string; connection: RsqlConnection } | undefined;
  const snapshot = async (): Promise<RsqlConnection> => {
    const config = await readConfig();
    const fingerprint = JSON.stringify(config);
    if (current?.fingerprint !== fingerprint) current = { fingerprint, connection: createConnection(config, budgets, appId) };
    return current.connection;
  };
  return {
    snapshot,
    async database(objectId: string, options?: RsqlRequestOptions) {
      return (await snapshot()).database(objectId, options);
    },
    /**
     * This app's objects whose id starts with `prefix`, in id order, one page after `after`. The platform records an
     * object before its database exists and forgets it only once the database is gone, so the listing names every
     * database the app may hold under that prefix, also one an interrupted operation left.
     */
    async objects(prefix: string, opts: { after?: string; limit?: number; signal?: AbortSignal } = {}): Promise<string[]> {
      if (!prefix) throw new TypeError("A prefix names the objects to list.");
      const limit = Math.min(Math.max(1, Math.trunc(opts.limit ?? 100)), 1000);
      try {
        const rows = await withinSignal(placedObjectsQuery(appId, prefix, opts.after ?? "", limit), opts.signal);
        return rows.map((row) => row.object_id);
      } catch {
        throw new RsqlTransportError("rsql_unavailable");
      }
    },
  };
}

const connections = new Map<string, ReturnType<typeof createHandle>>();

/** Reuse an app-scoped handle; settings follow the shared cache and request signals belong to database(). */
export function connectRsql(budgets: RsqlBudgets) {
  for (const value of [budgets.statementMs, budgets.resultBytes, budgets.exportMs])
    if (!Number.isSafeInteger(value) || value <= 0) throw new TypeError("RSQL budgets must be positive safe integers.");
  const appId = rsqlApplicationId();
  const key = JSON.stringify([appId, budgets.statementMs, budgets.resultBytes, budgets.exportMs]);
  let handle = connections.get(key);
  if (!handle) {
    handle = createHandle(appId, { ...budgets });
    connections.set(key, handle);
  }
  return handle;
}
export type { RsqlResult } from "@k2b/rsql";
