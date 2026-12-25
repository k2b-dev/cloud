import { normalizeServer } from "@k2b/speedtest";

/**
 * The measurement server of the site, from the address it is built with. Without one there is none. The address is an
 * origin, because the content security policy of the page names exactly it.
 */
export const speedtestServer = (address: string | undefined): string | undefined => {
  if (!address?.trim()) return undefined;
  const refuse = () =>
    new Error(
      "TOOLS_SPEEDTEST_SERVER must be an origin such as https://speedtest.example.org, without a path. " +
        "Only localhost and 127.0.0.1 may use http.",
    );
  let server: string;
  try {
    server = normalizeServer(address.trim());
  } catch {
    throw refuse();
  }
  // A policy knows no IPv6 address, and a name with other signs would change the policy instead of naming a server.
  if (server !== new URL(server).origin || !/^[a-z0-9._-]+$/.test(new URL(server).hostname)) throw refuse();
  return server;
};
