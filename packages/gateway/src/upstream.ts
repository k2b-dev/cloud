import { isIP } from "node:net";
import { REQUEST_IDLE_TIMEOUT_SECONDS } from "@k2b/cloud/server/request-timeout.ts";
import { withNetworkDeadline } from "@k2b/cloud/services/network-transport";

const IDEMPOTENT_METHODS = new Set(["GET", "HEAD", "OPTIONS", "PUT", "DELETE", "TRACE"]);
const CONNECT_ERRORS = new Set(["ECONNREFUSED", "EHOSTUNREACH", "ENETUNREACH", "ConnectionRefused"]);

// A refused address can remain in Docker DNS briefly while its network detaches.
// Keep only the latest refusal per origin, for one DNS-wait budget, and use it
// only when DNS also supplies an alternative. This never delays single-address recovery.
const refusedAddresses = new Map<string, { address: string; timer: ReturnType<typeof setTimeout> }>();
const rememberRefusal = (origin: string, address: string) => {
  clearTimeout(refusedAddresses.get(origin)?.timer);
  const timer = setTimeout(() => refusedAddresses.delete(origin), REQUEST_IDLE_TIMEOUT_SECONDS * 1000);
  timer.unref();
  refusedAddresses.set(origin, { address, timer });
};

const pendingLookups = new Map<string, Promise<Bun.DNSLookup[]>>();

const lookup = (hostname: string) => {
  const pending = pendingLookups.get(hostname);
  if (pending) return pending;
  const work = Bun.dns.lookup(hostname, { backend: "system", socketType: "tcp" }).finally(() => pendingLookups.delete(hostname));
  pendingLookups.set(hostname, work);
  return work;
};

/** No address cache: even a fresh Bun fetch socket otherwise reuses HTTP's cached DNS answer. */
const resolveAddresses = async (hostname: string, signal: AbortSignal | undefined): Promise<string[]> => {
  const answers = await withNetworkDeadline(
    REQUEST_IDLE_TIMEOUT_SECONDS * 1000,
    signal,
    new DOMException("Upstream DNS lookup timed out", "TimeoutError"),
    () => lookup(hostname),
  );
  // Respect the resolver's preferred family (including local reachability).
  // Rotate replicas within that family without promoting a less usable family.
  const addresses = [...new Set(answers.filter(({ family }) => family === answers[0]?.family).map(({ address }) => address))];
  if (addresses.length === 0) throw Object.assign(new Error("No upstream address"), { code: "ENOTFOUND" });
  return addresses;
};

/** DNS and connection selection belong to the gateway, while Host and TLS retain the application's origin. */
export const fetchUpstream = async (target: URL, init: BunFetchRequestInit, requestIndex: number): Promise<Response> => {
  const hostname = target.hostname.replace(/^\[|\]$/g, "");
  if (isIP(hostname)) return fetch(target.href, init);
  const signal = init.signal ?? undefined;
  const addresses = await resolveAddresses(hostname, signal);
  const alternatives = addresses.filter((address) => address !== refusedAddresses.get(target.origin)?.address);
  const candidates = alternatives.length ? alternatives : addresses;
  const address = candidates[requestIndex % candidates.length]!;
  const send = async (address: string) => {
    const pinned = new URL(target);
    pinned.hostname = isIP(address) === 6 ? `[${address}]` : address;
    try {
      return await fetch(pinned.href, {
        ...init,
        // Bun uses serverName for both SNI and certificate verification, rather
        // than the pinned IP or the HTTP Host field. Never disable verification.
        ...(target.protocol === "https:" ? { tls: { ...init.tls, serverName: hostname } } : {}),
      });
    } catch (error) {
      const code = error instanceof Error && "code" in error ? error.code : undefined;
      if (typeof code === "string" && CONNECT_ERRORS.has(code)) rememberRefusal(target.origin, address);
      throw error;
    }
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
