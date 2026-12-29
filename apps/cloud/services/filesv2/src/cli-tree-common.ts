import type { BigIntStats } from "node:fs";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { type CloudCliContext, type CloudCliText, cliText } from "@k2b/cloud/cli";
import { cloudRequestError, REQUEST_TIMEOUT_MS, readWithin } from "./cli-request";
import { pause, retryAfter } from "./cli-wait";

const reasonText = (error: unknown) => (error instanceof Error ? error.message : String(error));
/** Half of a surrogate pair stands alone for a byte that is not UTF-8, as in Python. No name that is UTF-8 holds one. */
const BYTE = 0xdc00;
/** The name of a local entry. Each byte that is not UTF-8 keeps its value, so two names never become one text. */
export function localName(bytes: Buffer): string {
  let name = "";
  for (let at = 0; at < bytes.length; ) {
    const first = bytes[at]!;
    const character = bytes.subarray(at, at + (first < 0x80 ? 1 : first < 0xe0 ? 2 : first < 0xf0 ? 3 : 4));
    const text = character.toString("utf8");
    const valid = Buffer.from(text).equals(character);
    name += valid ? text : String.fromCharCode(BYTE + first);
    at += valid ? character.length : 1;
  }
  return name;
}
/**
 * Control characters and those that change the direction of the text. A name may hold them, and a terminal would obey:
 * break the line, cover what stands there, or hide everything that follows. The last range are the bytes of `localName`.
 */
const UNSEEN = /[\\\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069\udc80-\udcff]/gu;
const WRITTEN: Record<string, string> = { "\\": "\\\\", "\n": "\\n", "\r": "\\r", "\t": "\\t" };
/**
 * Any text as exactly one line that shows all of it. A real backslash is doubled, so it never looks like a written form.
 * `\x80` to `\xff` are bytes that are not UTF-8; a character with such a number is written `\u0080`.
 */
export const readableLine = (text: string) =>
  text.replace(UNSEEN, (character) => {
    const code = character.charCodeAt(0);
    const byte = code >= BYTE ? code - BYTE : code < 0x80 ? code : null;
    return WRITTEN[character] ?? (byte === null ? `\\u${code.toString(16).padStart(4, "0")}` : `\\x${byte.toString(16).padStart(2, "0")}`);
  });
/**
 * Runs a command whose text output is made of readable lines: whatever it prints or fails with, one call is one line.
 * JSON escapes such characters itself.
 */
export async function inReadableLines(ctx: CloudCliContext, run: (ctx: CloudCliContext) => Promise<void>): Promise<void> {
  if (ctx.options.output !== "text") return run(ctx);
  try {
    await run({ ...ctx, print: (line = "") => ctx.print(readableLine(line)), error: (line) => ctx.error(readableLine(line)) });
  } catch (error) {
    const line = readableLine(reasonText(error));
    throw line === reasonText(error) ? error : new Error(line);
  }
}
export const PARALLEL_TRANSFERS = 4;
const RETRY_DELAYS_MS = [1_000, 3_000, 10_000] as const;

/** The reason why Cloud refused something, without the status in front. */
export const reasonOf = (error: unknown) => reasonText(error).replace(/^\d{3} /, "");
export const statusOf = (error: unknown) => Number(/^(\d{3}) /.exec(error instanceof Error ? error.message : "")?.[1] ?? 0);

/** Every further request would fail the same way, so the command stops instead of naming each remaining file. */
export class TreeStopError extends Error {}

/**
 * One repeatable Cloud request. A whole tree asks far more often than a person: 429 only means wait and ask again.
 * Short outages are waited out; the last answer decides.
 */
export async function treeRequest<T extends object>(
  ctx: Pick<CloudCliContext, "options" | "readJson">,
  signal: AbortSignal,
  send: (signal: AbortSignal) => Promise<Parameters<CloudCliContext["readJson"]>[0] & Pick<Response, "headers" | "body">>,
): Promise<T> {
  for (let attempt = 0; ; ) {
    signal.throwIfAborted();
    try {
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]);
      const response = await send(deadline);
      if (response.status === 429) {
        await response.body?.cancel();
        await pause(retryAfter(response), signal);
        continue;
      }
      const value = await readWithin<T | null>(ctx, deadline, Promise.resolve(response));
      // `readJson` turns an answer that broke off into null.
      if (value === null) throw new TypeError("The answer broke off.");
      return value;
    } catch (error) {
      signal.throwIfAborted();
      const status = statusOf(error);
      const unreachable = error instanceof TypeError || (error instanceof DOMException && error.name === "TimeoutError");
      const delay = RETRY_DELAYS_MS[attempt++];
      if (delay !== undefined && (unreachable || [502, 503, 504].includes(status))) {
        await pause(delay, signal);
        continue;
      }
      if (status === 401) throw new TreeStopError(reasonOf(error));
      if (error instanceof TypeError) throw new TreeStopError(cliText(ctx, { en: "Cloud does not answer.", de: "Cloud antwortet nicht." }));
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

/** Runs at most `size` tasks at once. The first failure that a task does not handle itself ends the others through `stop`. */
export class TaskPool {
  readonly #active = new Set<Promise<void>>();
  constructor(
    private readonly size: number,
    private readonly signal: AbortSignal,
    private readonly stop: (error: unknown) => void,
  ) {}
  async add(task: () => Promise<void>): Promise<void> {
    while (this.#active.size >= this.size) await Promise.race(this.#active);
    this.signal.throwIfAborted();
    const running = task()
      .catch(this.stop)
      .finally(() => this.#active.delete(running));
    this.#active.add(running);
  }
  async drain(): Promise<void> {
    await this.settle();
    this.signal.throwIfAborted();
  }
  /** Waits for what still runs, without a new failure, before files and databases are closed. */
  async settle(): Promise<void> {
    await Promise.all(this.#active);
  }
}

/** Size and SHA-256 of a local file. A symbolic link is not followed. */
export async function hashLocalFile(path: string, signal: AbortSignal): Promise<{ size: number; sha256: string }> {
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const hash = new Bun.CryptoHasher("sha256");
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let size = 0;
    for (;;) {
      signal.throwIfAborted();
      const { bytesRead } = await handle.read(buffer, 0, buffer.length);
      if (bytesRead === 0) return { size, sha256: hash.digest("hex") };
      hash.update(buffer.subarray(0, bytesRead));
      size += bytesRead;
    }
  } finally {
    await handle.close();
  }
}
/** Changes with every write to a local file. File numbers do not fit into a JavaScript number on every system. */
export const localStamp = (info: Pick<BigIntStats, "dev" | "ino" | "size" | "mtimeNs" | "ctimeNs">) =>
  [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":");
export const inodeOf = (info: Pick<BigIntStats, "dev" | "ino">) => `${info.dev}:${info.ino}`;

export const errorCode = (error: unknown) => (error instanceof Error && "code" in error ? String(error.code) : "");
/** Errors of the local disk that make every further file fail. */
export const localDiskFailure = (error: unknown) => ["ENOSPC", "EDQUOT", "EROFS", "EIO", "EMFILE", "ENFILE"].includes(errorCode(error));

export function treeProgress(ctx: Pick<CloudCliContext, "options" | "error">, line: () => CloudCliText) {
  if (ctx.options.output !== "text") return { done() {} };
  const tty = process.stderr.isTTY;
  let shown = false;
  // runtime-timer: progress of one terminal command, cleared with done()
  const timer = setInterval(
    () => {
      // The line before is replaced. Only this leaves out `ctx.error`, which shows such characters instead of sending them.
      if (tty && shown) process.stderr.write("\x1b[1A\x1b[2K");
      ctx.error(cliText(ctx, line()));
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
    if (!controller.signal.aborted && !(error instanceof TreeStopError)) throw error;
    const reason = controller.signal.aborted
      ? cliText(ctx, { en: "The save was stopped before the end.", de: "Die Sicherung wurde vor dem Ende abgebrochen." })
      : reasonOf(error);
    throw new Error(
      `${reason} ${cliText(ctx, {
        en: "It is incomplete. Run the same command again to continue.",
        de: "Sie ist unvollständig. Führe denselben Befehl erneut aus, um fortzufahren.",
      })}`,
    );
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}
