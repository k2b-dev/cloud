import { spyOn } from "bun:test";
import { sql } from "@k2b/cloud";
import { REQUEST_IDLE_TIMEOUT_SECONDS } from "@k2b/cloud/server";
import * as services from "@k2b/cloud/services";
import { createProxyStats, proxyRequest } from "../../../gateway/src/proxy";
import { buildRouteTable } from "../../../gateway/src/trie";
import { type Caller, listen } from "./storages.test-fixture";

/** A file whose content only the object storage of a test has. */
export const versionOf = async (storage: string, size: number) => {
  const [id, version] = [crypto.randomUUID(), crypto.randomUUID()];
  await sql`
    WITH entry AS (
      INSERT INTO files.entries (id, storage_id, parent_id, name, version_id)
      VALUES (${id}::uuid, ${storage}::uuid, ${storage}::uuid, 'file ' || ${id}::text, ${version}::uuid)
    )
    INSERT INTO files.versions (entry_id, id, content_id, size, fingerprint)
    VALUES (${id}::uuid, ${version}::uuid, gen_random_uuid(), ${size}::bigint, sha256(''))`;
  return { id, version };
};

/**
 * Files behind a real HTTP server, and the gateway in front of it. A `hurry` of 20 makes the 240 seconds that both allow
 * a reader 20 times shorter. The timer of Bun counts in steps of four seconds.
 */
export const listenWithGateway = (hurry = 1) => {
  const shorter = (seconds: number) => (seconds > REQUEST_IDLE_TIMEOUT_SECONDS ? Math.ceil(seconds / hurry) : seconds);
  const files = listen(shorter);
  const table = buildRouteTable([{ prefix: "/", appId: "files", baseUrl: files.url.href }]);
  const telemetry = spyOn(services, "publishRequestTelemetry").mockImplementation(() => {});
  const gateway = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: REQUEST_IDLE_TIMEOUT_SECONDS,
    fetch: (req, server) =>
      proxyRequest(
        req,
        table,
        createProxyStats(),
        () => {},
        null,
        (of, seconds) => server.timeout(of, shorter(seconds)),
      ),
  });
  return {
    files,
    gateway,
    ways: { directly: files.url, "through the gateway": gateway.url },
    async stop() {
      await gateway.stop(true);
      await files.stop(true);
      telemetry.mockRestore();
    },
  };
};
export type Ways = keyof ReturnType<typeof listenWithGateway>["ways"];

export const contentUrl = (server: URL, id: string) => new URL(`/api/files/entries/${id}/content`, server);
export const headersOf = (caller: Caller, range?: string) => ({ cookie: caller.headers.cookie ?? "", ...(range ? { range } : {}) });
