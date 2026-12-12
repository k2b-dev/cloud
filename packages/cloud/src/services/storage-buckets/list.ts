import { readS3Answer, type S3Connection, s3Request } from "../../_internal/s3-request";
import { REQUEST_IDLE_TIMEOUT_SECONDS } from "../../server/request-timeout";
import { withNetworkDeadline } from "../network-transport";

/** Bun's native S3 listing has no abort option. Sign this bounded read and use an abortable HTTP transport. */
export const listStoragePackages = async (config: S3Connection, callerSignal?: AbortSignal) =>
  withNetworkDeadline(
    REQUEST_IDLE_TIMEOUT_SECONDS * 1000,
    callerSignal,
    Object.assign(new Error("Storage listing deadline exceeded"), { code: "ETIMEDOUT" }),
    async (deadlineSignal) => {
      const controller = new AbortController();
      const signal = AbortSignal.any([deadlineSignal, controller.signal]);
      try {
        const pages = await Promise.all(
          ["private/", "public/"].map(async (prefix) => {
            const response = await s3Request(config, {
              method: "GET",
              key: "",
              query: { delimiter: "/", "encoding-type": "url", "list-type": "2", "max-keys": "1000", prefix },
              signal,
            });
            if (!response.ok) {
              await response.body?.cancel();
              throw Object.assign(new Error("Storage listing failed"), { code: String(response.status) });
            }
            // S3 returns at most 1,000 entries with 1,024-byte keys. Allow URL encoding plus XML overhead.
            const xml = await readS3Answer(response, 1000 * 1024 * 4);
            if (!/<IsTruncated>(true|false)<\/IsTruncated>/.test(xml)) throw new Error("Invalid storage listing");
            const packages: string[] = [];
            for (const match of xml.matchAll(/<CommonPrefixes>\s*<Prefix>([^<]*)<\/Prefix>\s*<\/CommonPrefixes>/g)) {
              const path = decodeURIComponent(match[1]!);
              if (!path.startsWith(prefix)) continue;
              const name = path.slice(prefix.length).replace(/\/$/, "");
              if (/^[a-z][a-z0-9-]{0,79}$/.test(name)) packages.push(name);
            }
            return { packages, truncated: xml.includes("<IsTruncated>true</IsTruncated>") };
          }),
        );
        return { packages: [...new Set(pages.flatMap((page) => page.packages))].sort(), truncated: pages.some((page) => page.truncated) };
      } finally {
        controller.abort();
      }
    },
  );
