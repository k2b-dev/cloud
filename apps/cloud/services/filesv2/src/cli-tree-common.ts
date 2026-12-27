import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { type CloudCliContext, type CloudCliText, cliText } from "@k2b/cloud/cli";
import { cloudRequestError, readWithin } from "./cli-request";
import { CHECKSUM_BYTES_LIMIT } from "./contracts";

export const PARALLEL_TRANSFERS = 4;
const RETRY_DELAYS_MS = [1_000, 3_000, 10_000] as const;

export const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    signal.addEventListener("abort", stop, { once: true });
  });

const retryAfter = (response: Response) => {
  const seconds = Number(response.headers.get("retry-after"));
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 60) * 1000 : 1_000;
};
/** A tree asks far more often than a person. Cloud then answers 429, which only means: wait and ask again. */
export async function patiently(send: () => Promise<Response>, signal: AbortSignal): Promise<Response> {
  for (;;) {
    const response = await send();
    if (response.status !== 429) return response;
    await response.body?.cancel();
    await pause(retryAfter(response) + Math.random() * 250, signal);
  }
}

/** The reason why Cloud refused something, without the status in front. */
export const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error)).replace(/^\d{3} /, "");
export const statusOf = (error: unknown) => Number(/^(\d{3}) /.exec(error instanceof Error ? error.message : "")?.[1] ?? 0);

/** No answer from Cloud, or no longer signed in: every further request would fail the same way, so the command stops. */
export class TreeStopError extends Error {}

/** One repeatable Cloud request. Short outages are waited out; the last answer decides. */
export async function treeRequest<T>(
  ctx: Pick<CloudCliContext, "options" | "readJson">,
  signal: AbortSignal,
  send: (signal: AbortSignal) => Promise<Parameters<CloudCliContext["readJson"]>[0]>,
  timeout = 60_000,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try {
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeout)]);
      const response = await patiently(() => send(deadline) as Promise<Response>, signal);
      return await readWithin<T>(ctx, deadline, Promise.resolve(response));
    } catch (error) {
      signal.throwIfAborted();
      const status = statusOf(error);
      const unreachable = error instanceof TypeError || (error instanceof DOMException && error.name === "TimeoutError");
      const delay = RETRY_DELAYS_MS[attempt];
      if (delay !== undefined && (unreachable || [502, 503, 504].includes(status))) {
        await pause(delay, signal);
        continue;
      }
      if (status === 401) throw new TreeStopError(reasonOf(error));
      if (error instanceof TypeError)
        throw new TreeStopError(cliText(ctx, { en: "No connection to Cloud.", de: "Keine Verbindung zu Cloud." }));
      if (unreachable)
        try {
          cloudRequestError(ctx, error);
        } catch (failure) {
          throw new TreeStopError(reasonOf(failure));
        }
      throw error;
    }
  }
}

/** Runs at most `size` tasks at once. The first failure that is not handled in a task ends the work. */
export class TaskPool {
  readonly #active = new Set<Promise<void>>();
  #failure: { error: unknown } | null = null;
  constructor(
    private readonly size: number,
    private readonly signal: AbortSignal,
  ) {}
  async add(task: () => Promise<void>): Promise<void> {
    while (this.#active.size >= this.size && !this.#failure) await Promise.race(this.#active);
    this.#check();
    const running = task()
      .catch((error: unknown) => {
        this.#failure ??= { error };
      })
      .finally(() => this.#active.delete(running));
    this.#active.add(running);
  }
  async drain(): Promise<void> {
    await Promise.all(this.#active);
    this.#check();
  }
  /** Waits for what still runs, without a new failure, before files and databases are closed. */
  async settle(): Promise<void> {
    await Promise.all(this.#active);
  }
  #check() {
    this.signal.throwIfAborted();
    if (this.#failure) throw this.#failure.error;
  }
}

export type LocalHash = { size: number; sha256: string; parts: string[] };
/** SHA-256 of a local file and of each part that Cloud reads back in one request. A symbolic link is not followed. */
export async function hashLocalFile(path: string, signal: AbortSignal): Promise<LocalHash> {
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const whole = new Bun.CryptoHasher("sha256");
    let part = new Bun.CryptoHasher("sha256");
    const parts: string[] = [];
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let size = 0;
    for (;;) {
      signal.throwIfAborted();
      // A part ends exactly at the limit: 1 MiB reads divide it, and a shorter read stays inside the same part.
      const room = CHECKSUM_BYTES_LIMIT - (size % CHECKSUM_BYTES_LIMIT);
      const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, room));
      if (bytesRead === 0) break;
      const bytes = buffer.subarray(0, bytesRead);
      whole.update(bytes);
      part.update(bytes);
      size += bytesRead;
      if (size % CHECKSUM_BYTES_LIMIT === 0) {
        parts.push(part.digest("hex"));
        part = new Bun.CryptoHasher("sha256");
      }
    }
    if (size === 0 || size % CHECKSUM_BYTES_LIMIT !== 0) parts.push(part.digest("hex"));
    return { size, sha256: whole.digest("hex"), parts };
  } finally {
    await handle.close();
  }
}
/** Changes with every write to a local file. */
export const localStamp = (info: { size: number; mtimeMs: number; ctimeMs: number; ino: number; dev: number }) =>
  JSON.stringify([info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs]);
export const inodeOf = (info: { ino: number; dev: number }) => `${info.dev}:${info.ino}`;

/** Errors of the local disk that make every further file fail. */
export const localDiskFailure = (error: unknown) =>
  error instanceof Error && "code" in error && ["ENOSPC", "EDQUOT", "EROFS", "EIO", "EMFILE", "ENFILE"].includes(String(error.code));

export function treeProgress(ctx: Pick<CloudCliContext, "options" | "error">, line: () => CloudCliText) {
  if (ctx.options.output !== "text") return { done() {} };
  const tty = process.stderr.isTTY;
  let shown = false;
  // runtime-timer: progress of one terminal command, cleared with done()
  const timer = setInterval(
    () => {
      ctx.error(`${tty && shown ? "\x1b[1A\x1b[2K" : ""}${cliText(ctx, line())}`);
      shown = true;
    },
    tty ? 1_000 : 30_000,
  );
  return { done: () => clearInterval(timer) };
}

/** Ctrl-C ends the running transfers; what is finished stays, and the same command continues. */
export async function interruptible<T>(ctx: Pick<CloudCliContext, "options">, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    return await run(controller.signal);
  } catch (error) {
    if (!controller.signal.aborted) throw error;
    throw new Error(
      cliText(ctx, {
        en: "Stopped before the end. Run the same command again to continue.",
        de: "Vor dem Ende abgebrochen. Führe denselben Befehl erneut aus, um fortzufahren.",
      }),
    );
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}
