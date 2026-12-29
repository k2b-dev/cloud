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
  state: "coming" | "complete" | { failed: unknown };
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
 * | A piece is coming, or waits to be asked for again | The one of the store: `silentMs` since the last byte of any piece |
 * | The reader waits for the next piece | The same one, and no other. After a third of `silentMs` they get what is there |
 * | The reader takes nothing, and all pieces ahead are here | None. No request is open. The HTTP server watches the reader |
 *
 * So a reader who pauses does not make the store silent. A slow store does not make the reader look absent either: they
 * hear something at least every `silentMs` and a bit, far within the time that an HTTP server waits for them.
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
  const receive = async (piece: Piece) => {
    const answer = await open({ start: piece.received, endExclusive: piece.endExclusive }, etag, wanted);
    if (answer.etag === null || (etag !== undefined && answer.etag !== etag)) {
      await answer.body.cancel();
      throw new S3RequestFailure("download", 206, "PreconditionFailed");
    }
    etag = answer.etag;
    fill();
    for await (const chunk of answer.body) {
      if (chunk.length === 0) continue;
      if (chunk.length > piece.endExclusive - piece.received) throw new S3RequestFailure("download", 206, "InvalidRangeResponse");
      piece.chunks.push(chunk);
      piece.received += chunk.length;
      listen();
      piece.changed();
    }
  };
  const complete = async (piece: Piece) => {
    for (let attempt = 0; ; attempt++) {
      try {
        await receive(piece);
      } catch (error) {
        wanted.throwIfAborted();
        // Before the first answer the reader knows nothing yet, so a refusal can still reach them as one.
        if (etag === undefined || !passes(error)) throw error;
      }
      if (piece.received === piece.endExclusive) return;
      // Nothing of what is asked for again has reached the reader: they have only bytes that stay.
      await sleep(RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)], undefined, { signal: wanted });
    }
  };
  const request = (piece: Piece) => {
    pieces.push(piece);
    if (coming++ === 0) listen();
    awaitNetworkOperation(complete(piece), wanted)
      .then(
        () => (piece.state = "complete"),
        (failed: unknown) => (piece.state = { failed }),
      )
      .finally(() => {
        if (--coming === 0) clearTimeout(silence);
        piece.changed();
      });
  };
  /** Asks for the pieces ahead of the reader. The first one goes alone, because it says which object the others belong to. */
  const fill = () => {
    while (!wanted.aborted && next < endExclusive && pieces.length < (etag === undefined ? 1 : DOWNLOAD_PIECES)) {
      const piece = { start: next, endExclusive: Math.min(next + DOWNLOAD_PIECE_BYTES, endExclusive), received: next };
      request({ ...piece, chunks: [], ready: 0, state: "coming", changed: () => {} });
      next = piece.endExclusive;
    }
  };
  /** The next bytes for the reader: of a complete piece, or of what is there of it when it comes slowly. */
  const take = async (piece: Piece): Promise<Uint8Array> => {
    if (piece.ready === 0) {
      let late = false;
      const timer = setTimeout(() => {
        late = true;
        piece.changed();
      }, silentMs / 3);
      // The last bytes always wait for the end of the answer, which shows whether the piece is right.
      const partly = () => late && piece.chunks.length > 0 && piece.received < piece.endExclusive;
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
    if (piece.state === "complete" && piece.chunks.length === 0) pieces.shift();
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
