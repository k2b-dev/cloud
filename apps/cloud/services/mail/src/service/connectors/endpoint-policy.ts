import { isIP } from "node:net";
import { domainToASCII } from "node:url";
import { NetworkTargetBlockedError, type PublicNetworkAddress, resolvePublicNetworkAddresses } from "@k2b/cloud/services/network-security";
import { withNetworkDeadline } from "@k2b/cloud/services/network-transport";
import { isUnsafeNetworkHostname } from "@k2b/cloud/shared";
import type { MailEndpoint } from "../../contracts";

export type ResolvedEndpoint = MailEndpoint & {
  host: string;
  addresses: PublicNetworkAddress[];
};

/** Why Mail refuses a server name: not a valid host name, not publicly reachable, not found, or its lookup timed out. */
export type EndpointPolicyReason = "invalid" | "private" | "unresolved" | "timeout";

export class EndpointPolicyError extends Error {
  // A lookup that timed out says nothing about the host, so it keeps its own code and can be retried.
  readonly code: "ENDPOINT_BLOCKED" | "ENDPOINT_DNS_TIMEOUT";
  constructor(
    message: string,
    readonly reason: EndpointPolicyReason,
  ) {
    super(message);
    this.name = "EndpointPolicyError";
    this.code = reason === "timeout" ? "ENDPOINT_DNS_TIMEOUT" : "ENDPOINT_BLOCKED";
  }
}

const normalizeHost = (rawHost: string): string => {
  const trimmed = rawHost.trim().replace(/\.$/, "").toLowerCase();
  if (!trimmed || trimmed.length > 253 || /[\s/@\\]/.test(trimmed)) throw new EndpointPolicyError("Invalid endpoint host", "invalid");

  const unbracketed = trimmed.startsWith("[") && trimmed.endsWith("]") ? trimmed.slice(1, -1) : trimmed;
  if (isIP(unbracketed)) return unbracketed;
  if (unbracketed.includes(":")) throw new EndpointPolicyError("Invalid endpoint host", "invalid");

  const ascii = domainToASCII(unbracketed);
  if (!ascii || ascii.length > 253) throw new EndpointPolicyError("Invalid endpoint host", "invalid");
  const labels = ascii.split(".");
  if (labels.some((label) => label.length < 1 || label.length > 63 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label))) {
    throw new EndpointPolicyError("Invalid endpoint host", "invalid");
  }

  if (isUnsafeNetworkHostname(ascii)) {
    throw new EndpointPolicyError("Endpoint host is not publicly routable", "private");
  }
  return ascii;
};

export const resolvePublicEndpoint = async (endpoint: MailEndpoint, timeoutMs = 5_000, signal?: AbortSignal): Promise<ResolvedEndpoint> => {
  const host = normalizeHost(endpoint.host);
  try {
    const resolved = await withNetworkDeadline(timeoutMs, signal, new EndpointPolicyError("Endpoint DNS lookup timed out", "timeout"), () =>
      resolvePublicNetworkAddresses(host),
    );
    const addresses = [...new Map(resolved.map((entry) => [entry.address, entry])).values()];
    return { ...endpoint, host, addresses };
  } catch (error) {
    if (error instanceof NetworkTargetBlockedError)
      throw new EndpointPolicyError("Endpoint host resolved to a non-public address", "private");
    if (error instanceof Error && error.message === "Network target could not be resolved") {
      throw new EndpointPolicyError("Endpoint host did not resolve", "unresolved");
    }
    throw error;
  }
};
