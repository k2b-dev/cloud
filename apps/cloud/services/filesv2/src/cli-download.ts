import { createWriteStream } from "node:fs";
import { link, lstat, mkdtemp, open, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { Transform, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { type CloudCliContext, cliText } from "@k2b/cloud/cli";
import { localDiskFailure } from "./cli-tree-common";
import { pause, retryAfter } from "./cli-wait";
import type { ArchiveDownload, DownloadLease } from "./contracts";

/** Without a byte for this long, a download counts as broken off. */
const STALL_MS = 60_000;

class TransferLimitError extends Error {}
class LeaseRequestError extends Error {
  constructor(cause: unknown) {
    super("lease request failed", { cause });
  }
}

/**
 * Why no content arrived: the store did not answer (`outage`), refused with `status`, or the transfer broke off. The
 * message never carries the lease, which is a bearer URL.
 */
export class TransferError extends Error {
  constructor(
    message: string,
    readonly kind: "outage" | "refused" | "broken",
    readonly status: number | null,
  ) {
    super(message);
  }
}

type RequestLease = (signal: AbortSignal) => Promise<DownloadLease | ArchiveDownload>;

/**
 * Only the lease request uses Cloud authentication; file bytes come straight
 * from Filegate. `consume` receives the body and returns the byte count it
 * stored. Every failure is reported without the lease, which is a bearer URL.
 * With `patient`, a store that answers 429 is waited for instead of counted as a failure.
 */
async function transfer(
  ctx: Pick<CloudCliContext, "options">,
  requestLease: RequestLease,
  consume: (body: ReadableStream<Uint8Array>, signal: AbortSignal) => Promise<number>,
  options: { signal?: AbortSignal; patient?: boolean } = {},
): Promise<number> {
  const controller = new AbortController();
  const cancelled = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
  const abort = () => controller.abort();
  process.once("SIGINT", abort);
  process.once("SIGTERM", abort);
  let failure: Pick<TransferError, "kind" | "status"> = { kind: "broken", status: null };
  try {
    let response: Response | undefined;
    for (let attempt = 0; attempt < 3; attempt++) {
      cancelled.throwIfAborted();
      // A patient caller limits each of its requests itself: one limit for all of them would end the wait after a 429.
      const requestSignal = options.patient ? cancelled : AbortSignal.any([cancelled, AbortSignal.timeout(60_000)]);
      // Cloud API errors carry no lease and explain themselves; only a cancelled request is reported as a failed download.
      const lease = await requestLease(requestSignal).catch((error: unknown) => {
        throw cancelled.aborted ? error : new LeaseRequestError(error);
      });
      const url = new URL(lease.url);
      if (
        !["http:", "https:"].includes(url.protocol) ||
        url.username ||
        url.password ||
        (lease.method !== "GET" && lease.method !== "POST")
      )
        throw new Error();
      const headersController = new AbortController();
      const headersTimeout = setTimeout(() => headersController.abort(), 60_000);
      try {
        // Archive leases are POSTed with their signed manifest; single files are plain GETs.
        response = await fetch(url, {
          method: lease.method,
          body: lease.method === "POST" ? new URLSearchParams({ manifest: lease.manifest }) : undefined,
          credentials: "omit",
          redirect: "error",
          headers: { "Accept-Encoding": "identity" },
          signal: AbortSignal.any([cancelled, headersController.signal]),
        }).catch((error: unknown) => {
          failure = { kind: "outage", status: null };
          throw error;
        });
      } finally {
        clearTimeout(headersTimeout);
      }
      if (response.status === 429 && options.patient) {
        await response.body?.cancel();
        await pause(retryAfter(response), cancelled);
        attempt--;
        continue;
      }
      if ([401, 403, 429, 502, 503, 504].includes(response.status) && attempt < 2) {
        await response.body?.cancel();
        continue;
      }
      break;
    }
    if (!response || response.status !== 200 || !response.body) {
      await response?.body?.cancel();
      if (response) failure = { kind: [429, 502, 503, 504].includes(response.status) ? "outage" : "refused", status: response.status };
      throw new Error();
    }
    const bytes = await consume(response.body, cancelled);
    const length = response.headers.get("content-length");
    if (length !== null && (!/^\d+$/.test(length) || Number(length) !== bytes)) throw new Error();
    cancelled.throwIfAborted();
    return bytes;
  } catch (error) {
    if (error instanceof TransferLimitError) throw error;
    if (error instanceof LeaseRequestError) throw error.cause;
    // A full or broken local disk is not a failed download.
    if (localDiskFailure(error)) throw error;
    // Fetch errors, redirect targets and response bodies may contain the bearer lease.
    throw new TransferError(
      cliText(ctx, {
        en: "Filegate download failed or was interrupted. No output file was saved; request a new download to retry.",
        de: "Der Filegate-Download ist fehlgeschlagen oder wurde abgebrochen. Es wurde keine Zieldatei gespeichert; starte den Download erneut.",
      }),
      failure.kind,
      failure.status,
    );
  } finally {
    process.off("SIGINT", abort);
    process.off("SIGTERM", abort);
  }
}

/**
 * Streams a leased download into the new file `part` and waits until the disk has it. The hash is the one of the bytes
 * that were written.
 */
export async function downloadPart(
  ctx: Pick<CloudCliContext, "options">,
  part: string,
  requestLease: RequestLease,
  options: { signal?: AbortSignal; patient?: boolean } = {},
): Promise<{ bytes: number; sha256: string }> {
  let sha256 = "";
  const bytes = await transfer(
    ctx,
    requestLease,
    async (body, signal) => {
      const hash = new Bun.CryptoHasher("sha256");
      const stalled = new AbortController();
      const watch = setTimeout(() => stalled.abort(), STALL_MS);
      const hashed = new Transform({
        transform(chunk: Uint8Array, _encoding, done) {
          watch.refresh();
          hash.update(chunk);
          done(null, chunk);
        },
      });
      try {
        await pipeline(body, hashed, createWriteStream(part, { flags: "wx", mode: 0o600 }), {
          signal: AbortSignal.any([signal, stalled.signal]),
        });
      } finally {
        clearTimeout(watch);
      }
      sha256 = hash.digest("hex");
      const written = await open(part, "r+");
      try {
        await written.sync();
        return (await written.stat()).size;
      } finally {
        await written.close();
      }
    },
    options,
  );
  return { bytes, sha256 };
}

/** Streams a leased download into a new local file; existing paths and symlinks are never overwritten. */
export async function downloadFile(ctx: Pick<CloudCliContext, "options">, output: string, requestLease: RequestLease) {
  const path = resolve(output);
  const exists = () => new Error(cliText(ctx, { en: "The output path already exists.", de: "Der Zielpfad existiert bereits." }));
  const existing = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (existing) throw exists();
  const temporary = await mkdtemp(join(dirname(path), ".filesv2-download-"));
  const part = join(temporary, "content");
  try {
    const { bytes } = await downloadPart(ctx, part, requestLease);
    // Unlike rename(), link() cannot overwrite a target created during the transfer.
    await link(part, path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "EEXIST") throw exists();
      throw error;
    });
    return { path, bytes };
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

/** Reads a leased download into memory and refuses, before returning anything, content above `limit` bytes. */
export async function readFile(ctx: Pick<CloudCliContext, "options">, limit: number, requestLease: RequestLease) {
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    await transfer(ctx, requestLease, async (body, signal) => {
      await pipeline(
        body,
        new Writable({
          write(chunk: Uint8Array, _encoding, done) {
            size += chunk.byteLength;
            if (size > limit) return done(new TransferLimitError());
            chunks.push(chunk);
            done();
          },
        }),
        { signal },
      );
      return size;
    });
  } catch (error) {
    if (!(error instanceof TransferLimitError)) throw error;
    throw new Error(
      cliText(ctx, {
        en: `The file is larger than ${limit / 1024 / 1024} MiB. Save it with get or --out.`,
        de: `Die Datei ist größer als ${limit / 1024 / 1024} MiB. Speichere sie mit get oder --out.`,
      }),
    );
  }
  return Buffer.concat(chunks);
}
