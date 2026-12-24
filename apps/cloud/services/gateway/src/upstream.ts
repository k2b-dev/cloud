import { isIP } from "node:net";
import { REQUEST_IDLE_TIMEOUT_SECONDS } from "@k2b/cloud/server/request-timeout.ts";
import { withNetworkDeadline } from "@k2b/cloud/services/network-transport";

const IDEMPOTENT_METHODS = new Set(["GET", "HEAD", "OPTIONS", "PUT", "DELETE", "TRACE"]);
const REFUSED_ERRORS = new Set(["ECONNREFUSED", "ConnectionRefused"]);
const UNREACHABLE_ERRORS = new Set(["EHOSTUNREACH", "ENETUNREACH"]);

// Docker DNS lists a replica from container start until its network detaches, so
// it also returns addresses that do not listen yet or no longer. Keep every such
// address for one DNS-wait budget, and avoid it only while DNS also supplies
// another one. This never delays single-address recovery.
const failedAddresses = new Map<string, ReturnType<typeof setTimeout>>();
const failedKey = (origin: string, address: string) => `${origin} ${address}`;
const rememberFailure = (origin: string, address: string) => {
  const key = failedKey(origin, address);
  clearTimeout(failedAddresses.get(key));
  const timer = setTimeout(() => failedAddresses.delete(key), REQUEST_IDLE_TIMEOUT_SECONDS * 1000);
  timer.unref();
  failedAddresses.set(key, timer);
};

const errorCode = (error: unknown) =>
  error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : undefined;

/**
 * May this request go to another address after `code`?
 *
 * A refused connect delivered nothing, whatever the method. The one exception is
 * Bun's own replay of an idempotent request after its reused socket broke, and
 * repeating an idempotent request is safe. Bun leaves the body untouched until a
 * socket is open; a locked stream proves the opposite. An unreachable host can
 * also end an established connection, so it stays limited to bodyless idempotent
 * requests. A peer reset, a timeout or an HTTP response never gets here.
 */
const mayTryAnotherAddress = (code: string | undefined, init: BunFetchRequestInit) => {
  if (code === undefined) return false;
  if (REFUSED_ERRORS.has(code)) return !(init.body instanceof ReadableStream && init.body.locked);
  return UNREACHABLE_ERRORS.has(code) && !init.body && IDEMPOTENT_METHODS.has(init.method ?? "GET");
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
  const tried = new Set<string>();
  const pick = (addresses: string[]) => {
    const untried = addresses.filter((address) => !tried.has(address));
    const healthy = untried.filter((address) => !failedAddresses.has(failedKey(target.origin, address)));
    const candidates = healthy.length ? healthy : untried;
    return candidates.length ? candidates[requestIndex % candidates.length] : undefined;
  };
  const send = async (address: string) => {
    const pinned = new URL(target);
    pinned.hostname = isIP(address) === 6 ? `[${address}]` : address;
    tried.add(address);
    try {
      return await fetch(pinned.href, {
        ...init,
        // Bun uses serverName for both SNI and certificate verification, rather
        // than the pinned IP or the HTTP Host field. Never disable verification.
        ...(target.protocol === "https:" ? { tls: { ...init.tls, serverName: hostname } } : {}),
      });
    } catch (error) {
      const code = errorCode(error);
      if (code !== undefined && (REFUSED_ERRORS.has(code) || UNREACHABLE_ERRORS.has(code))) rememberFailure(target.origin, address);
      throw error;
    }
  };

  let addresses = await resolveAddresses(hostname, signal);
  let address = pick(addresses)!;
  for (;;) {
    try {
      return await send(address);
    } catch (error) {
      if (signal?.aborted || !mayTryAnotherAddress(errorCode(error), init)) throw error;
      // One fresh lookup per request, then every other address at most once.
      if (tried.size === 1) addresses = await resolveAddresses(hostname, signal);
      const next = pick(addresses);
      if (!next) throw error;
      address = next;
    }
  }
};
