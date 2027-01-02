import { connect, isIP } from "node:net";
import { REQUEST_IDLE_TIMEOUT_SECONDS } from "@k2b/cloud/server/request-timeout.ts";
import { withNetworkDeadline } from "@k2b/cloud/services/network-transport";
import { kernelConnections } from "./kernel-connections";

const IDEMPOTENT_METHODS = new Set(["GET", "HEAD", "OPTIONS", "PUT", "DELETE", "TRACE"]);
const READ_METHODS = new Set(["GET", "HEAD"]);
const REFUSED_ERRORS = new Set(["ECONNREFUSED", "ConnectionRefused"]);
const UNREACHABLE_ERRORS = new Set(["EHOSTUNREACH", "ENETUNREACH"]);
/** Set by the gateway itself, so it never counts as an error that Bun reported. */
const SILENT_CONNECT_ERROR = "GATEWAY_SILENT_CONNECT";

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
 * requests. A timeout or an HTTP response never gets here, and a peer reset only
 * through the proof below.
 */
const mayTryAnotherAddress = (code: string | undefined, init: BunFetchRequestInit) => {
  if (code === undefined) return false;
  if (REFUSED_ERRORS.has(code)) return !(init.body instanceof ReadableStream && init.body.locked);
  return UNREACHABLE_ERRORS.has(code) && !init.body && IDEMPOTENT_METHODS.has(init.method ?? "GET");
};

/**
 * Only a reset this soon after the gateway sent the request can be the one of a
 * replica that stopped before it took it. A later one more likely ends work.
 */
const EARLY_RESET_MS = 1_000;
/**
 * A replica on the same network answers a connection request within milliseconds.
 * Without an answer nothing is proven, and Linux repeats the request only after 1 s.
 */
const REFUSAL_PROOF_MS = 250;

/**
 * Does the address refuse a new connection? Then nothing listens there any more,
 * and a replica that stops in order has no request left that it took and did not
 * finish. An accepted connection is closed without a byte; silence and any other
 * failure prove nothing.
 */
const refusesConnections = (address: string, port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = connect({ host: address, port });
    const finish = (refused: boolean) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(refused);
    };
    const timer = setTimeout(finish, REFUSAL_PROOF_MS, false);
    socket.once("connect", () => finish(false)).on("error", (error) => finish(REFUSED_ERRORS.has(errorCode(error) ?? "")));
  });

/**
 * How long a GET or HEAD may wait before the gateway asks the kernel whether its
 * connection exists. Bun's fetch has no limit for connecting.
 *
 * Linux repeats an unanswered connection request after 1 s, and then after 2 s
 * (Linux 6.5 and newer) or 3 s. The limit lies between them: the first repetition
 * gets its chance, and no answer is on its way when the gateway decides. Measured
 * over 181 stops of a Docker replica: 273 connections got their answer from the
 * repetition after 1 s, mostly from a container that was just starting. 7 stayed
 * silent, and their requests were answered within 1.6 s. Before, 5 requests in the
 * same stops waited until the client gave up.
 */
const SILENT_CONNECT_MS = 1_500;
/** Repetitions happen on full seconds, so every later look stays half a second away from them. */
const SILENT_CONNECT_REPEAT_MS = 1_000;

/**
 * Calls `giveUp` once the kernel proves that the waiting request never left.
 *
 * The time until the answer proves nothing: a slow page looks the same. Neither
 * does a second connection to the address, because an app that is busy with this
 * very request may have a full queue. The kernel does know: as long as no
 * connection to the address exists, no request was sent there. It does not say
 * which connection belongs to which request, so any existing one means waiting.
 */
const watchSilentConnect = (origin: string, address: string, port: number, giveUp: () => void): (() => void) => {
  const begun = performance.now();
  const second = () => Math.floor((performance.now() - begun) / 1000);
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;
  const look = async () => {
    const lookedAt = second();
    const first = await kernelConnections(address, port);
    // Every connection exists, this one too: the app has the request. Without a
    // table the gateway knows nothing. In both cases it waits, however long it takes.
    if (stopped || !first || (first.established && !first.connecting)) return;
    if (first.unanswered) rememberFailure(origin, address);
    // The table can miss a line that moves while it is read, so two readings have
    // to agree, without a repeated connection request between them and the end.
    const again = await kernelConnections(address, port);
    if (stopped) return;
    const neverConnected = [first, again].every((state) => state?.unanswered && !state.established);
    if (neverConnected && lookedAt === second()) return giveUp();
    timer = setTimeout(look, SILENT_CONNECT_REPEAT_MS - ((performance.now() - begun - SILENT_CONNECT_MS) % SILENT_CONNECT_REPEAT_MS));
  };
  timer = setTimeout(look, SILENT_CONNECT_MS);
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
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
  const bodylessRead = !init.body && READ_METHODS.has(init.method ?? "GET");
  const port = Number(target.port) || (target.protocol === "https:" ? 443 : 80);
  const send = async (address: string) => {
    const pinned = new URL(target);
    pinned.hostname = isIP(address) === 6 ? `[${address}]` : address;
    tried.add(address);
    // Watch only a request that has somewhere else to go.
    const silent = bodylessRead && pick(addresses) !== undefined ? new AbortController() : undefined;
    const stopWatching =
      silent &&
      watchSilentConnect(target.origin, address, port, () =>
        silent.abort(Object.assign(new TypeError("Upstream did not answer the connection request"), { code: SILENT_CONNECT_ERROR })),
      );
    try {
      return await fetch(pinned.href, {
        ...init,
        ...(silent ? { signal: signal ? AbortSignal.any([signal, silent.signal]) : silent.signal } : {}),
        // Bun uses serverName for both SNI and certificate verification, rather
        // than the pinned IP or the HTTP Host field. Never disable verification.
        ...(target.protocol === "https:" ? { tls: { ...init.tls, serverName: hostname } } : {}),
      });
    } catch (error) {
      const code = errorCode(error);
      if (code !== undefined && (REFUSED_ERRORS.has(code) || UNREACHABLE_ERRORS.has(code))) rememberFailure(target.origin, address);
      throw error;
    } finally {
      stopWatching?.();
    }
  };

  let addresses = await resolveAddresses(hostname, signal);
  let address = pick(addresses)!;
  let silentAddress: string | undefined;
  let sentAfterReset = false;
  for (;;) {
    const sent = performance.now();
    try {
      return await send(address);
    } catch (error) {
      const code = errorCode(error);
      if (signal?.aborted) throw error;
      // Once for the whole request, and only with both proofs: an early reset, and a refused connection right after it.
      const replicaStopped =
        code === "ECONNRESET" &&
        !sentAfterReset &&
        bodylessRead &&
        performance.now() - sent <= EARLY_RESET_MS &&
        (await refusesConnections(address, port));
      // The person may have left, or the time limit ended, while the gateway asked.
      signal?.throwIfAborted();
      if (replicaStopped) {
        sentAfterReset = true;
        rememberFailure(target.origin, address);
      } else if (!(code === SILENT_CONNECT_ERROR || mayTryAnotherAddress(code, init))) throw error;
      if (code === SILENT_CONNECT_ERROR) silentAddress = address;
      // One fresh lookup per request, then every other address at most once.
      if (tried.size === 1) {
        const fresh = await resolveAddresses(hostname, signal).catch((failure: unknown) => {
          // After a reset, a DNS that names nobody leaves the answer about the reset.
          if (!replicaStopped) throw failure;
          signal?.throwIfAborted();
          throw error;
        });
        // The replicas known before stay an option if DNS meanwhile lists only the silent one.
        if (code !== SILENT_CONNECT_ERROR || pick(fresh)) addresses = fresh;
      }
      // If every other address refused, wait at the silent one: it got nothing yet.
      const next = pick(addresses) ?? silentAddress;
      if (!next) throw error;
      if (next === silentAddress) silentAddress = undefined;
      address = next;
    }
  }
};
