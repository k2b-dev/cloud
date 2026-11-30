import { createRsqlClient } from "@k2b/rsql";
import { z } from "zod";
import { sql } from "../runtime/clients";
import { parseNetworkAllowlistEnv } from "../shared/network-address";
import { createAllowedNetworkFetch } from "./allowed-network-fetch";
import { resolveRsqlNamespace, rsqlApplicationId } from "./rsql-namespace";
import { readStates } from "./settings/store";

export type RsqlConnectionConfig = { url: string; token: string; allowedTargets: string[] };
export type RsqlBudgets = { statementMs: number; resultBytes: number; exportMs: number; signal?: AbortSignal };
export class RsqlTransportError extends Error {
  constructor(readonly code: "rsql_unavailable" | "rsql_timeout" | "rsql_limit") {
    super(code);
  }
}
export async function readRsqlConfig(): Promise<RsqlConnectionConfig> {
  const states = await readStates(["rsql.url", "rsql.api_token", "rsql.allowed_targets"]);
  if ([...states.values()].some((state) => state.stored === "unreadable")) throw new RsqlTransportError("rsql_unavailable");
  const parsed = z.object({ url: z.string().url(), token: z.string().min(1), allowedTargets: z.array(z.string()) }).safeParse({
    url: states.get("rsql.url")?.value,
    token: states.get("rsql.api_token")?.value,
    allowedTargets: states.get("rsql.allowed_targets")?.value,
  });
  if (!parsed.success) throw new RsqlTransportError("rsql_unavailable");
  return { ...parsed.data, url: new URL(parsed.data.url).toString().replace(/\/+$/, "") };
}

/** Server-only connection. The running app owns all object keys opened through it. */
export function createRsqlConnection(config: RsqlConnectionConfig, budgets: RsqlBudgets) {
  if (!config.url || !config.token) throw new RsqlTransportError("rsql_unavailable");
  for (const value of [budgets.statementMs, budgets.resultBytes, budgets.exportMs])
    if (!Number.isSafeInteger(value) || value <= 0) throw new TypeError("RSQL budgets must be positive safe integers.");
  const appId = rsqlApplicationId();
  const request = createAllowedNetworkFetch(parseNetworkAllowlistEnv("rsql.allowed_targets", config.allowedTargets));
  const client = createRsqlClient({
    url: config.url,
    token: config.token,
    fetch: Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const exporting = new URL(String(input)).pathname.endsWith("/export");
        const timeout = AbortSignal.timeout(exporting ? budgets.exportMs : budgets.statementMs);
        try {
          const response = await request(input, {
            ...init,
            redirect: "error",
            signal: AbortSignal.any([timeout, ...[budgets.signal, init?.signal].filter((signal): signal is AbortSignal => !!signal)]),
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
          if (error instanceof RsqlTransportError) throw error;
          const expired =
            timeout.aborted ||
            (budgets.signal?.aborted && budgets.signal.reason instanceof DOMException && budgets.signal.reason.name === "TimeoutError");
          throw new RsqlTransportError(expired ? "rsql_timeout" : "rsql_unavailable");
        }
      },
      { preconnect: () => {} },
    ),
  });
  return {
    async database(objectId: string) {
      let namespace: string;
      try {
        namespace = await resolveRsqlNamespace(appId, objectId, config.url);
      } catch {
        throw new RsqlTransportError("rsql_unavailable");
      }
      const configuration = (bytes: number, timeoutMs: number) => {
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
        };
      };
      const { name, query, tables, table, changelog, overview } = client.ns(namespace);
      return {
        name,
        query,
        tables,
        table,
        changelog,
        overview,
        async create(bytes: number, timeoutMs: number) {
          const settings = configuration(bytes, timeoutMs);
          try {
            await sql`INSERT INTO rsql.namespaces(app_id,object_id,namespace,server_url) VALUES(${appId},${objectId},${namespace},${config.url})
            ON CONFLICT(app_id,object_id) DO NOTHING`;
            // Recheck placement after a concurrent provisioning intent.
            if ((await resolveRsqlNamespace(appId, objectId, config.url)) !== namespace) throw new RsqlTransportError("rsql_unavailable");
          } catch {
            throw new RsqlTransportError("rsql_unavailable");
          }
          return client.namespaces.create({ name: namespace, config: settings });
        },
        configure: (bytes: number, timeoutMs: number) => client.namespaces.update(namespace, configuration(bytes, timeoutMs)),
        export: () => client.namespaces.exportDb(namespace),
        async remove() {
          const result = await client.namespaces.delete(namespace);
          if (result.ok || result.status === 404) {
            try {
              await sql`DELETE FROM rsql.namespaces WHERE app_id=${appId} AND object_id=${objectId} AND namespace=${namespace}`;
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

/** Resolve the installation connection without exposing its credentials to the app's callers. */
export const connectRsql = async (budgets: RsqlBudgets) => createRsqlConnection(await readRsqlConfig(), budgets);
export type { RsqlResult } from "@k2b/rsql";
