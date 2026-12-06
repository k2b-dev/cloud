import { createHash, createHmac } from "node:crypto";
import { REQUEST_IDLE_TIMEOUT_SECONDS } from "../../server/request-timeout";
import { withNetworkDeadline } from "../network-transport";

type Connection = { endpoint: string; bucket: string; region: string; access_key_id: string; secret_access_key: string };
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const hmac = (key: string | Buffer, value: string) => createHmac("sha256", key).update(value).digest();
const encode = (value: string) =>
  encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);

/** Bun's native S3 listing has no abort option. Sign this bounded read and use an abortable HTTP transport. */
export const listStoragePackages = async (config: Connection, callerSignal?: AbortSignal) =>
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
            const url = new URL(config.endpoint);
            url.pathname = `/${encode(config.bucket)}`;
            const query = `delimiter=%2F&encoding-type=url&list-type=2&max-keys=1000&prefix=${encode(prefix)}`;
            url.search = query;
            const date = new Date().toISOString().replace(/[:-]|\.\d{3}/g, "");
            const day = date.slice(0, 8);
            const scope = `${day}/${config.region}/s3/aws4_request`;
            const payload = hash("");
            const headers = `host:${url.host}\nx-amz-content-sha256:${payload}\nx-amz-date:${date}\n`;
            const signed = "host;x-amz-content-sha256;x-amz-date";
            const canonical = `GET\n${url.pathname}\n${query}\n${headers}\n${signed}\n${payload}`;
            const key = hmac(hmac(hmac(hmac(`AWS4${config.secret_access_key}`, day), config.region), "s3"), "aws4_request");
            const signature = createHmac("sha256", key)
              .update(`AWS4-HMAC-SHA256\n${date}\n${scope}\n${hash(canonical)}`)
              .digest("hex");
            // Only operators configure these origins; redirecting a signed request is never allowed.
            const response = await fetch(url, {
              signal,
              redirect: "error",
              headers: {
                "x-amz-date": date,
                "x-amz-content-sha256": payload,
                authorization: `AWS4-HMAC-SHA256 Credential=${config.access_key_id}/${scope}, SignedHeaders=${signed}, Signature=${signature}`,
              },
            });
            if (!response.ok) {
              await response.body?.cancel();
              throw Object.assign(new Error("Storage listing failed"), { code: String(response.status) });
            }
            const reader = response.body?.getReader();
            if (!reader) throw new Error("Storage listing has no body");
            let size = 0;
            const chunks: Uint8Array[] = [];
            try {
              for (;;) {
                const next = await reader.read();
                if (next.done) break;
                size += next.value.byteLength;
                // S3 returns at most 1,000 entries with 1,024-byte keys. Allow URL encoding plus XML overhead.
                if (size > 1000 * 1024 * 4) throw new Error("Storage listing exceeds its page budget");
                chunks.push(next.value);
              }
            } finally {
              await reader.cancel().catch(() => {});
              reader.releaseLock();
            }
            const xml = Buffer.concat(chunks).toString("utf8");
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
