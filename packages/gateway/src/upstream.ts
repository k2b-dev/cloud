import { isIP } from "node:net";
import { REQUEST_IDLE_TIMEOUT_SECONDS } from "@k2b/cloud/server/request-timeout.ts";
import { withNetworkDeadline } from "@k2b/cloud/services/network-transport";

const IDEMPOTENT_METHODS = new Set(["GET", "HEAD", "OPTIONS", "PUT", "DELETE", "TRACE"]);
const CONNECT_ERRORS = new Set(["ECONNREFUSED", "EHOSTUNREACH", "ENETUNREACH"]);

/** No address cache: even a fresh Bun fetch socket otherwise reuses HTTP's cached DNS answer. */
const resolveAddresses = async (hostname: string, signal: AbortSignal | undefined): Promise<string[]> => {
  const answers = await withNetworkDeadline(
    REQUEST_IDLE_TIMEOUT_SECONDS * 1000,
    signal,
    new DOMException("Upstream DNS lookup timed out", "TimeoutError"),
    () => Bun.dns.lookup(hostname, { backend: "system", socketType: "tcp" }),
  );
  // Resolver order can rotate. A stable order gives each app's request counter
  // round-robin selection without another process-local per-host registry.
  const addresses = [...new Set(answers.map(({ address }) => address))].sort();
  if (addresses.length === 0) throw Object.assign(new Error("No upstream address"), { code: "ENOTFOUND" });
  return addresses;
};

/** DNS and connection selection belong to the gateway, while Host and TLS retain the application's origin. */
export const fetchUpstream = async (target: URL, init: BunFetchRequestInit, requestIndex: number): Promise<Response> => {
  const hostname = target.hostname.replace(/^\[|\]$/g, "");
  if (isIP(hostname)) return fetch(target.href, init);
  const signal = init.signal ?? undefined;
  const addresses = await resolveAddresses(hostname, signal);
  const address = addresses[requestIndex % addresses.length]!;
  const send = (address: string) => {
    const pinned = new URL(target);
    pinned.hostname = isIP(address) === 6 ? `[${address}]` : address;
    return fetch(pinned.href, {
      ...init,
      // Bun uses serverName for both SNI and certificate verification, rather
      // than the pinned IP or the HTTP Host field. Never disable verification.
      ...(target.protocol === "https:" ? { tls: { ...init.tls, serverName: hostname } } : {}),
    });
  };
  try {
    return await send(address);
  } catch (error) {
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    if (
      signal?.aborted ||
      init.body ||
      !IDEMPOTENT_METHODS.has(init.method ?? "GET") ||
      typeof code !== "string" ||
      !CONNECT_ERRORS.has(code)
    )
      throw error;
    // At most one fresh lookup and one other address. A peer reset, a timeout,
    // an HTTP response or a streamed body cannot enter this replay path.
    const fresh = (await resolveAddresses(hostname, signal)).filter((candidate) => candidate !== address);
    const next = fresh.length ? fresh[requestIndex % fresh.length] : undefined;
    if (!next) throw error;
    return send(next);
  }
};
