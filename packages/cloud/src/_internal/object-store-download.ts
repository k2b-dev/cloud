import { setTimeout as sleep } from "node:timers/promises";
import { awaitNetworkOperation } from "../services/network-transport";
import { S3RequestFailure } from "./s3-multipart";

/**
 * What one request brings, and how many of these pieces a download holds or asks for at most. So one download stays below
 * 4 MiB, also when its reader pauses. Smaller or fewer pieces were slower than one request for everything.
 */
export const DOWNLOAD_PIECE_BYTES = 1024 ** 2;
export const DOWNLOAD_PIECES = 3;
/** The waits before a piece is asked for again. The last one repeats, until the store was silent for too long. */
const RETRY_MS = [250, 500, 1000, 2000, 4000];

export type ObjectRange = { start: number; endExclusive: number };
export type OpenRange = (
  range: ObjectRange,
  etag: string | undefined,
  signal: AbortSignal,
) => Promise<{ body: ReadableStream<Uint8Array>; etag: string | null }>;

type Piece = ObjectRange & {
  /** Where the bytes that are here end. */
  received: number;
  /** What is here and not with the reader yet, as it arrived. The reader may have the first `ready` of these. */
  chunks: Uint8Array[];
  ready: number;
  state: "coming" | "stopped" | "complete" | { failed: unknown };
  /** Ends its request, and keeps what is here. */
  stop: () => void;
  /** Wakes the reader that waits for this piece. */
  changed: () => void;
};

/** Whether asking again can help. Any other answer stays the same, such as "not there", "not allowed" or "changed". */
const passes = (error: unknown): boolean => {
  const status = error instanceof S3RequestFailure ? error.status : undefined;
  return status === undefined || status >= 500 || status === 408 || status === 429;
};

/**
 * An interval of an object for a reader who may take as long as they like. It comes in pieces, a few ahead of the reader.
 * Only progress counts, never the time for a piece or for the whole. Which clock runs when:
 *
 * | State | Clock |
 * | --- | --- |
 * | Pieces are coming, or wait to be asked for again | The one of the store: `silentMs` since the last byte of any of them |
 * | The reader has waited a third of `silentMs` for the next piece, and something of it is here | The same. They get it |
 * | The same, and nothing of it is here | The same, but only the next piece still counts: until it is complete, no other one is asked for, and requests that run stop |
 * | The reader takes nothing, and all pieces ahead are here | None. No request is open. The HTTP server watches the reader |
 *
 * So a reader who pauses does not make the store silent. A slow store does not make the reader look absent either: bytes
 * that the reader cannot have yet never hide for long that the next ones stay away. The reader hears something within
 * `silentMs` and a third of it, or the download ends. That is far within the time that an HTTP server waits for them.
 *
 * All pieces come from the object that answered first (`If-Match`). When it has changed, or when a piece stays away, the
 * stream fails after the bytes before it. It never ends early as if it were complete.
 */
export const downloadObjectRange = (
  open: OpenRange,
  { start, endExclusive }: ObjectRange,
  { signal, silentMs }: { signal?: AbortSignal; silentMs: number },
): ReadableStream<Uint8Array> => {
  const over = new AbortController();
  const wanted = signal ? AbortSignal.any([signal, over.signal]) : over.signal;
  const pieces: Piece[] = [];
  let next = start;
  let etag: string | undefined;
  let coming = 0;
  /** The reader has waited too long for the next piece, and nothing of it is here. Until it is complete, only it is asked for. */
  let starving = false;
  let silence: ReturnType<typeof setTimeout> | undefined;
  const listen = () => {
    clearTimeout(silence);
    if (wanted.aborted) return;
    silence = setTimeout(() => over.abort(new DOMException("The object store sent nothing for too long.", "TimeoutError")), silentMs);
  };
  const end = (reason: unknown) => {
    clearTimeout(silence);
    over.abort(reason);
    pieces.length = 0;
  };

  /** One request for what is still missing of a piece. */
  const receive = async (piece: Piece, signal: AbortSignal) => {
    const answer = await open({ start: piece.received, endExclusive: piece.endExclusive }, etag, signal);
    if (answer.etag === null || (etag !== undefined && answer.etag !== etag)) {
      await answer.body.cancel();
      throw new S3RequestFailure("download", 206, "PreconditionFailed");
    }
    etag = answer.etag;
    fill();
    for await (const chunk of answer.body) {
      // A piece that was stopped may have another request by now, and that one brings these bytes.
      signal.throwIfAborted();
      if (chunk.length === 0) continue;
      if (chunk.length > piece.endExclusive - piece.received) throw new S3RequestFailure("download", 206, "InvalidRangeResponse");
      piece.chunks.push(chunk);
      piece.received += chunk.length;
      listen();
      piece.changed();
    }
  };
  const complete = async (piece: Piece, signal: AbortSignal) => {
    for (let attempt = 0; piece.received < piece.endExclusive; attempt++) {
      // Nothing of what is asked for again has reached the reader: they have only bytes that stay.
      if (attempt > 0) await sleep(RETRY_MS[Math.min(attempt, RETRY_MS.length) - 1], undefined, { signal });
      try {
        await receive(piece, signal);
      } catch (error) {
        signal.throwIfAborted();
        // Before the first answer the reader knows nothing yet, so a refusal can still reach them as one.
        if (etag === undefined || !passes(error)) throw error;
      }
    }
  };
  const request = (piece: Piece) => {
    const stopped = new AbortController();
    const signal = AbortSignal.any([wanted, stopped.signal]);
    piece.state = "coming";
    piece.stop = () => {
      piece.state = "stopped";
      stopped.abort();
    };
    if (coming++ === 0) listen();
    awaitNetworkOperation(complete(piece, signal), signal)
      .then(
        () => "complete" as const,
        (failed: unknown) => ({ failed }),
      )
      .then((state) => {
        // A piece that was stopped may have another request by now.
        if (!stopped.signal.aborted) piece.state = state;
        if (--coming === 0) clearTimeout(silence);
        piece.changed();
      });
  };
  /** Asks for the pieces ahead of the reader. The first one goes alone, because it says which object the others belong to. */
  const fill = () => {
    if (starving) return;
    for (const piece of pieces) if (piece.state === "stopped") request(piece);
    while (!wanted.aborted && next < endExclusive && pieces.length < (etag === undefined ? 1 : DOWNLOAD_PIECES)) {
      const range = { start: next, endExclusive: Math.min(next + DOWNLOAD_PIECE_BYTES, endExclusive) };
      const piece: Piece = { ...range, received: next, chunks: [], ready: 0, state: "stopped", stop: () => {}, changed: () => {} };
      pieces.push(piece);
      request(piece);
      next = piece.endExclusive;
    }
  };
  /** The next bytes for the reader: of a complete piece, or of what is there of it when it comes slowly. */
  const take = async (piece: Piece): Promise<Uint8Array> => {
    if (piece.ready === 0) {
      let late = false;
      // The last bytes always wait for the end of the answer, which shows whether the piece is right.
      const partly = () => late && piece.chunks.length > 0 && piece.received < piece.endExclusive;
      const timer = setTimeout(() => {
        late = true;
        piece.changed();
        if (partly()) return;
        starving = true;
        for (const ahead of pieces) if (ahead !== piece && ahead.state === "coming") ahead.stop();
      }, silentMs / 3);
      try {
        while (piece.state === "coming" && !partly()) await new Promise<void>((resolve) => (piece.changed = resolve));
      } finally {
        clearTimeout(timer);
      }
      if (typeof piece.state === "object") throw piece.state.failed;
      piece.ready = piece.chunks.length;
    }
    const chunk = piece.chunks.shift();
    if (!chunk) throw new Error("A piece of a download has ended without its bytes.");
    piece.ready--;
    if (piece.state === "complete" && piece.chunks.length === 0) {
      pieces.shift();
      starving = false;
    }
    return chunk;
  };

  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          signal?.throwIfAborted();
          fill();
          const [piece] = pieces;
          if (!piece) throw new Error("A download has no piece left before its end.");
          controller.enqueue(await take(piece));
          fill();
          if (next === endExclusive && pieces.length === 0) controller.close();
        } catch (error) {
          end(error);
          throw error;
        }
      },
      cancel: end,
    },
    { highWaterMark: 0 },
  );
};
