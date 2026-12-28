import { z } from "zod";
import { CODE_REQUEST_LIMITS } from "./request-limits";

/** The supervisor sends these beside the script's calls: a piece is neither a call of the run nor input of one. */
export const CODE_FILE_PIECES_OPERATION = "runtime.file";
/** So many chunks leave the sandbox as one stream. A call for each chunk would cost its process far more memory. */
export const CODE_FILE_STREAM_CHUNKS = 4;

/** SDK methods that write their file in pieces, with the argument that supplies them. */
export const CODE_FILE_PIECES_SOURCES = Object.freeze({
  "core.file.text.from-pieces.v1": "pieces",
  "core.file.sheet.rows-to-csv.v1": "rows",
} as const);

const id = z.uuid();
const count = z.number().int().nonnegative().safe();
/** One file at a time is opened, filled piece by piece in order, and finished with its exact extent. */
export const CodeFilePiecesSchema = z.discriminatedUnion("op", [
  z
    .object({
      op: z.literal("open"),
      capability: z.enum(["core.file.text.from-pieces.v1", "core.file.sheet.rows-to-csv.v1"]),
      input: z.record(z.string().max(256), z.json()),
    })
    .strict(),
  z
    .object({
      op: z.literal("append"),
      id,
      piece: count,
      chunk: z
        .string()
        .min(1)
        .max(4 * Math.ceil(CODE_REQUEST_LIMITS.fileChunkBytes / 3))
        .regex(/^[A-Za-z0-9+/]*={0,2}$/),
    })
    .strict(),
  z.object({ op: z.literal("finish"), id, pieces: count, bytes: count }).strict(),
  z.object({ op: z.literal("abort"), id }).strict(),
]);
export type CodeFilePieces = z.infer<typeof CodeFilePiecesSchema>;

/** `messages` are Core's sentences in the run's language for what only the sandbox can notice; `{number}` is the piece or row. */
export const CodeFileOpenedSchema = z
  .object({
    id,
    decimal: z.string().min(1).max(8),
    messages: z.object({ source: z.string(), piece: z.string(), row: z.string(), column: z.string(), columns: z.string() }).strict(),
  })
  .strict();
export type CodeFileOpened = z.infer<typeof CodeFileOpenedSchema>;

/** One encoded piece with its lease proof. */
export const CODE_FILE_PIECE_REQUEST_BYTES = 2 * CODE_REQUEST_LIMITS.fileChunkBytes;
