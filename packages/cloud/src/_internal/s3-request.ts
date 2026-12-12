import { createHash, createHmac } from "node:crypto";

/** The resolved connection of one bucket; never includes a caller-supplied endpoint. */
/** Request bodies own a plain ArrayBuffer; `fetch` does not accept shared memory. */
export type S3Bytes = Uint8Array<ArrayBuffer>;
export type S3Connection = { endpoint: string; bucket: string; region: string; access_key_id: string; secret_access_key: string };

const sha256 = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const hmac = (key: string | Buffer, value: string) => createHmac("sha256", key).update(value).digest();
/** RFC 3986 encoding as SigV4 requires; `/` separates path segments and stays literal there. */
export const s3Encode = (value: string) =>
  encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
export const s3ObjectPath = (connection: Pick<S3Connection, "bucket">, key: string) =>
  `/${s3Encode(connection.bucket)}${key ? `/${key.split("/").map(s3Encode).join("/")}` : ""}`;

export type S3RequestInput = {
  method: "GET" | "HEAD" | "PUT" | "POST" | "DELETE";
  /** Object path below the bucket, already validated; empty addresses the bucket. */
  key: string;
  query?: Record<string, string>;
  /** Extra headers; all are signed. */
  headers?: Record<string, string>;
  body?: S3Bytes;
  signal: AbortSignal;
};

/** A header value as SigV4 signs it: trimmed, inner whitespace collapsed to one space. */
export const s3HeaderValue = (value: string): string => value.trim().replace(/\s+/g, " ");

/**
 * AWS Signature Version 4 for one request: every given header is signed, `host` always. Pure, so it can be checked
 * against AWS's published examples.
 */
export const signS3 = (input: {
  method: string;
  host: string;
  /** Already encoded path. */
  path: string;
  /** Already encoded and sorted query string, without `?`. */
  query: string;
  /** Lower-case names; must include `x-amz-date` and `x-amz-content-sha256`. */
  headers: Record<string, string>;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
}): string => {
  const date = input.headers["x-amz-date"]!;
  const day = date.slice(0, 8);
  const scope = `${day}/${input.region}/s3/aws4_request`;
  const all: Record<string, string> = { ...input.headers, host: input.host };
  const signedNames = Object.keys(all).sort();
  const canonicalHeaders = signedNames.map((name) => `${name}:${s3HeaderValue(all[name]!)}\n`).join("");
  const signed = signedNames.join(";");
  const canonical = `${input.method}\n${input.path}\n${input.query}\n${canonicalHeaders}\n${signed}\n${input.headers["x-amz-content-sha256"]}`;
  const key = hmac(hmac(hmac(hmac(`AWS4${input.secretAccessKey}`, day), input.region), "s3"), "aws4_request");
  const signature = createHmac("sha256", key)
    .update(`AWS4-HMAC-SHA256\n${date}\n${scope}\n${sha256(canonical)}`)
    .digest("hex");
  return `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope}, SignedHeaders=${signed}, Signature=${signature}`;
};

/** Sorted, RFC 3986-encoded query string as SigV4 and the request both use. */
export const s3Query = (query: Record<string, string>): string =>
  Object.entries(query)
    .map(([name, value]) => [s3Encode(name), s3Encode(value)] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, value]) => `${name}=${value}`)
    .join("&");

/**
 * One SigV4-signed, path-style request through `fetch`, so the caller's signal reaches the transport.
 * Bun's native S3 client has no abort option for listing, multipart or server-side copy.
 */
export const s3Request = (connection: S3Connection, input: S3RequestInput): Promise<Response> => {
  const url = new URL(connection.endpoint);
  url.pathname = s3ObjectPath(connection, input.key);
  const query = s3Query(input.query ?? {});
  url.search = query;
  const headers: Record<string, string> = {
    "x-amz-content-sha256": sha256(input.body ?? ""),
    "x-amz-date": new Date().toISOString().replace(/[:-]|\.\d{3}/g, ""),
  };
  // Sent exactly as signed: SigV4 trims each value and collapses its inner whitespace.
  for (const [name, value] of Object.entries(input.headers ?? {})) headers[name.toLowerCase()] = s3HeaderValue(value);
  const authorization = signS3({
    method: input.method,
    host: url.host,
    path: url.pathname,
    query,
    headers,
    region: connection.region,
    accessKeyId: connection.access_key_id,
    secretAccessKey: connection.secret_access_key,
  });
  // Only operators configure these origins; redirecting a signed request is never allowed.
  return fetch(url, {
    method: input.method,
    signal: input.signal,
    redirect: "error",
    body: input.body,
    headers: { ...headers, authorization },
  });
};

/** Read a small control answer (XML) with a byte budget; S3 control answers stay far below it. */
export const readS3Answer = async (response: Response, budget = 1024 * 1024): Promise<string> => {
  const reader = response.body?.getReader();
  if (!reader) return "";
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > budget) throw new Error("Object store answer exceeds its budget");
      chunks.push(next.value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString("utf8");
};

/** S3 reports some failures inside a 200 answer (CompleteMultipartUpload, CopyObject). */
export const s3ErrorCode = (xml: string): string | undefined => /<Error>[\s\S]*?<Code>([^<]*)<\/Code>/.exec(xml)?.[1];
export const xmlValue = (xml: string, tag: string): string | undefined =>
  new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(xml)?.[1]?.replaceAll("&quot;", '"').replaceAll("&amp;", "&");
