import { PassThrough, type Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import type { ProviderConnectionInput } from "../contracts";
import { imapSmtpConnector } from "./connectors";
import { withDownloadMemory } from "./processing-memory-budget";
import { isProviderAuthenticationFailure } from "./provider-errors";

const MIN_PIECE_BYTES = 256 * 1024;
const FIRST_PIECE_BYTES = 1024 * 1024;
const MAX_PIECE_BYTES = 4 * 1024 * 1024;
/** What the last try of a piece asks for: no more than a download that was not made in pieces took at once. */
const LAST_TRY_BYTES = 64 * 1024;
/** How long one piece should take, so that other work of the mailbox never waits much longer. */
const PIECE_MS = 1_000;
const PIECE_RETRY_DELAYS_MS = [500, 2_000];
const WRITE_BYTES = 64 * 1024;

/** The next piece takes about PIECE_MS at the speed of the last one. */
export const nextPieceBytes = (bytes: number, elapsedMs: number): number =>
  Math.min(MAX_PIECE_BYTES, Math.max(MIN_PIECE_BYTES, Math.round((bytes / Math.max(1, elapsedMs)) * PIECE_MS)));

/**
 * Downloads the source of a large message in pieces and hands it to `deliver` as one stream.
 *
 * Between two pieces it calls `yieldTurn` when `turnWanted` says so. Its connection is closed by
 * then, so other work of the mailbox gets both the turn and the connection. A piece that fails is
 * fetched again by itself. The pieces of all downloads share one room in memory.
 *
 * Returns null, without calling `deliver`, when the server no longer has the message.
 */
export const downloadSourceInPieces = async <T>(params: {
  runtime: ProviderConnectionInput;
  folderPath: string;
  uidValidity: string;
  uid: number;
  turnWanted: () => Promise<boolean>;
  yieldTurn: () => Promise<void>;
  deliver: (source: Readable) => Promise<T>;
  signal: AbortSignal;
}): Promise<{ result: T } | null> => {
  // Small, so that a piece leaves this process before the next one is fetched.
  const source = new PassThrough({ highWaterMark: 1 });
  // The reader of the stream learns of an error, too; without one it must not end the process.
  source.on("error", () => undefined);
  const closed = new AbortController();
  source.once("close", () => closed.abort(Object.assign(new Error("The message source was closed"), { code: "SOURCE_CLOSED" })));
  const signal = AbortSignal.any([params.signal, closed.signal]);
  const write = (bytes: Buffer): Promise<void> =>
    new Promise((resolve, reject) => {
      const stop = (): void => reject(signal.reason);
      if (signal.aborted) return stop();
      signal.addEventListener("abort", stop, { once: true });
      source.write(bytes, (error) => {
        signal.removeEventListener("abort", stop);
        if (error) reject(error);
        else resolve();
      });
    });

  let offset = 0;
  let pieceBytes = FIRST_PIECE_BYTES;
  const reader: { result?: Promise<T> } = {};
  const fetchPiece = async (runtime: ProviderConnectionInput) => {
    for (let attempt = 0; ; attempt += 1) {
      const startedAt = performance.now();
      try {
        const piece = await imapSmtpConnector.fetchSourcePiece(
          runtime,
          params.folderPath,
          { uidValidity: params.uidValidity, uid: params.uid, start: offset, maxBytes: pieceBytes },
          signal,
        );
        return piece ? { bytes: piece.bytes, elapsedMs: performance.now() - startedAt } : null;
      } catch (error) {
        const retryDelay = PIECE_RETRY_DELAYS_MS[attempt];
        if (signal.aborted || retryDelay === undefined || isProviderAuthenticationFailure(error)) throw error;
        // A connection that broke may only be too slow for this much at once.
        pieceBytes = attempt === 0 ? MIN_PIECE_BYTES : LAST_TRY_BYTES;
        await delay(retryDelay, undefined, { signal });
      }
    }
  };
  /** Loads pieces over one connection until the source is complete, is gone, or another needs the turn. */
  const loadTurn = (): Promise<"complete" | "missing" | "wanted"> =>
    imapSmtpConnector.withSession(params.runtime, async (runtime) => {
      while (true) {
        // The connector holds a piece twice while it puts it together.
        const step = await withDownloadMemory({ weightBytes: 2 * pieceBytes, label: "download", signal }, async () => {
          const piece = await fetchPiece(runtime);
          if (!piece) {
            if (offset === 0) return "missing" as const;
            throw Object.assign(new Error("The message source is no longer available"), { code: "MESSAGE_SOURCE_MISSING" });
          }
          if (!reader.result) {
            reader.result = params.deliver(source);
            // Awaited below, also when the download fails first.
            reader.result.catch(() => undefined);
          }
          for (let start = 0; start < piece.bytes.length; start += WRITE_BYTES) {
            await write(piece.bytes.subarray(start, start + WRITE_BYTES));
          }
          offset += piece.bytes.length;
          // The connector answers with fewer bytes than asked for only at the end.
          if (piece.bytes.length < pieceBytes) return "complete" as const;
          pieceBytes = nextPieceBytes(piece.bytes.length, piece.elapsedMs);
          return null;
        });
        if (step) return step;
        if (await params.turnWanted()) return "wanted";
      }
    });
  try {
    for (let turn = await loadTurn(); turn !== "complete"; turn = await loadTurn()) {
      if (turn === "missing") return null;
      await params.yieldTurn();
    }
    source.end();
  } catch (error) {
    source.destroy(error instanceof Error ? error : new Error("The message source could not be downloaded"));
    if (!reader.result) throw error;
    // The reader's own outcome says more than that it closed the stream.
    return { result: await reader.result };
  } finally {
    if (!reader.result) source.destroy();
  }
  if (!reader.result) throw new Error("A complete message source was not delivered");
  return { result: await reader.result };
};
