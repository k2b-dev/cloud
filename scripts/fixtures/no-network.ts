/**
 * Preload for a unit suite whose tests must not reach the network:
 * `bun test --preload scripts/fixtures/no-network.ts`.
 *
 * A request to a host that a test does not replace usually fails at once, because the name does not exist. One lost DNS
 * packet turns the same request into a wait of 5 seconds or more, and the test hits its limit without naming a cause.
 * Here such a request fails at once and the test fails with its address, even when the code under test treats a failed
 * request as "not available". Loopback servers that a test starts itself stay reachable.
 */
import { afterEach } from "bun:test";

const network = globalThis.fetch;
const refused: string[] = [];

/** The address of a request that would leave this machine. */
const foreignAddress = (input: string | URL | Request): string | undefined => {
  const address = input instanceof Request ? input.url : String(input);
  const url = URL.canParse(address) ? new URL(address) : undefined;
  if (!url || !/^https?:$/.test(url.protocol)) return undefined;
  if (url.hostname === "localhost" || url.hostname === "[::1]" || /^127\./.test(url.hostname)) return undefined;
  return `${url.origin}${url.pathname}`;
};

globalThis.fetch = Object.assign(
  async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const address = foreignAddress(input);
    if (!address) return network(input, init);
    refused.push(address);
    throw new TypeError(`Tests reach no network: replace the request to ${address}`);
  },
  { preconnect: network.preconnect },
);

afterEach(() => {
  const addresses = [...new Set(refused.splice(0))];
  if (addresses.length) throw new Error(`The test did not replace ${addresses.join(", ")}`);
});
