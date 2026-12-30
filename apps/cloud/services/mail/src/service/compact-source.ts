/**
 * The compact form of a message: the original without its large attachments, compressed. Mail stores each attachment as a
 * file anyway, so the form only names it. {@link takeApart} builds the form and {@link putTogether} builds the original.
 *
 * # Format, version 1
 *
 * A process must be able to read this version for as long as messages exist. A change that a reader of version 1 would
 * misread needs a new version. All numbers count bytes, and every position counts from the start of the original.
 *
 * | Bytes          | Content |
 * | -------------- | ------- |
 * | 0 to 2         | ASCII `MCS` |
 * | 3              | the version, `0x01`. A reader refuses every other value. |
 * | 4 to 7         | the length `H` of the head, unsigned, little endian, at most {@link HEAD_LIMIT} |
 * | 8 to `8+H-1`   | the head: JSON in UTF-8, see below |
 * | from `8+H` on  | the rest: one zstd frame (RFC 8878), window of at most 8 MiB. Unpacked, it is the original without its cut parts. |
 *
 * The head is `{ "length": number, "sha256": string, "parts": [start, length, width, eol, size, sha256][] }`:
 *
 * - `length`, `sha256`: length and SHA-256 (lowercase hex) of the original.
 * - `parts`: the parts that were cut out, in ascending order and without overlap. The unpacked rest is therefore exactly
 *   `length` minus the sum of all part lengths. One part is:
 *   - `start`, `length`: the cut bytes of the original, from the first to the last Base64 character. The line end after
 *     the last line belongs to the rest.
 *   - `width`: characters in every line but the last one, which holds 1 to `width`. A part of one line has its length here.
 *   - `eol`: the line end between two lines, 1 for LF and 2 for CR LF.
 *   - `size`, `sha256`: length and SHA-256 of the decoded file.
 *
 * To build the original, copy the rest up to `start`, write the file in Base64 (RFC 4648 section 4, with padding) in lines
 * of `width` characters, continue with the rest, and compare length and SHA-256 at the end.
 *
 * The form does not say where a file is. A reader looks it up by SHA-256 and size among the attachments of the message that
 * the form belongs to, and never anywhere else.
 */
import { Readable } from "node:stream";
import { createZstdCompress, createZstdDecompress, constants as zlib } from "node:zlib";
import { z } from "zod";
import { MAIL_OBJECT_LIMIT } from "./blob-objects";

const MAGIC = Buffer.from([0x4d, 0x43, 0x53]);
export const COMPACT_SOURCE_VERSION = 1;
const PRELUDE_BYTES = 8;
/** A smaller attachment stays in: a reference to it would save next to nothing. */
export const MIN_PART_BYTES = 4096;
const MIN_WIDTH = 4;
const PART_LIMIT = 10_000;
const HEAD_LIMIT = 2 * 1024 * 1024;
/** Storage keeps the form in pieces of this size, so reading it never needs more than one of them. */
export const COMPACT_PIECE_BYTES = 1024 * 1024;
const LEVEL = 9;
const WINDOW_LOG_LIMIT = 23;
// A multiple of 4, so every full block decodes on its own.
const BASE64_BLOCK = 64 * 1024;

export const MESSAGE_SOURCE_UNBUILDABLE = "MESSAGE_SOURCE_UNBUILDABLE";
/** The form, or a file it names, does not give the original. Trying again does not help, unlike with a storage outage. */
const unbuildable = (reason: string, cause?: unknown) =>
  Object.assign(new Error(`The original message cannot be built: ${reason}`, { cause }), { code: MESSAGE_SOURCE_UNBUILDABLE });
const errorCode = (error: unknown) => (error && typeof error === "object" && "code" in error ? error.code : undefined);
export const isUnbuildableSource = (error: unknown): boolean => errorCode(error) === MESSAGE_SOURCE_UNBUILDABLE;

type Bytes = AsyncIterable<Uint8Array> | Iterable<Uint8Array>;
/** An attachment as Mail stores it. */
export type StoredFile = { size: number; read: () => AsyncIterable<Uint8Array> };
/** The attachments of one message by the SHA-256 of their content. */
export type StoredFiles = ReadonlyMap<string, StoredFile>;

const sha256Schema = z.string().regex(/^[0-9a-f]{64}$/);
const count = z.number().int().nonnegative();
const headSchema = z.object({
  length: count.max(MAIL_OBJECT_LIMIT),
  sha256: sha256Schema,
  parts: z
    .tuple([count, count, count.min(MIN_WIDTH), z.union([z.literal(1), z.literal(2)]), count.min(1), sha256Schema])
    .array()
    .max(PART_LIMIT),
});
type Part = { start: number; length: number; width: number; eol: 1 | 2; size: number; sha256: string };
export type CompactHead = { length: number; sha256: string; parts: Part[] };

const encodedLength = ({ size, width, eol }: Part) => {
  const characters = Math.ceil(size / 3) * 4;
  return characters + (Math.ceil(characters / width) - 1) * eol;
};

const parseHead = (bytes: Uint8Array): CompactHead => {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (error) {
    throw unbuildable("its head is not readable", error);
  }
  const parsed = headSchema.safeParse(value);
  if (!parsed.success) throw unbuildable("its head is not valid", parsed.error);
  const parts = parsed.data.parts.map(([start, length, width, eol, size, sha256]) => ({ start, length, width, eol, size, sha256 }));
  let end = 0;
  for (const part of parts) {
    if (part.start < end || part.length !== encodedLength(part)) throw unbuildable("its parts do not fit");
    end = part.start + part.length;
  }
  if (end > parsed.data.length) throw unbuildable("its parts do not fit");
  return { length: parsed.data.length, sha256: parsed.data.sha256, parts };
};

/** Reads exact amounts from chunks of any size. */
const cursor = (chunks: Bytes) => {
  const source = (async function* () {
    yield* chunks;
  })();
  let ahead: Uint8Array = new Uint8Array();
  const fill = async () => {
    while (ahead.byteLength === 0) {
      const next = await source.next();
      if (next.done) return false;
      ahead = next.value;
    }
    return true;
  };
  return {
    async *take(length: number) {
      for (let left = length; left > 0; ) {
        if (!(await fill())) throw unbuildable("it ends too early");
        const bytes = ahead.subarray(0, left);
        ahead = ahead.subarray(bytes.byteLength);
        left -= bytes.byteLength;
        yield bytes;
      }
    },
    async *remaining() {
      while (await fill()) {
        const bytes = ahead;
        ahead = new Uint8Array();
        yield bytes;
      }
    },
    atEnd: async () => !(await fill()),
    close: () => source.return(undefined),
  };
};
type Cursor = ReturnType<typeof cursor>;

const collect = async (chunks: AsyncIterable<Uint8Array>) => {
  const parts: Uint8Array[] = [];
  for await (const chunk of chunks) parts.push(chunk);
  return Buffer.concat(parts);
};

const takeHead = async (form: Cursor): Promise<CompactHead> => {
  const prelude = await collect(form.take(PRELUDE_BYTES));
  if (!prelude.subarray(0, MAGIC.length).equals(MAGIC)) throw unbuildable("it is not a compact message");
  const version = prelude[MAGIC.length];
  if (version !== COMPACT_SOURCE_VERSION) throw unbuildable(`its version ${version} is unknown`);
  const length = prelude.readUInt32LE(4);
  if (length > HEAD_LIMIT) throw unbuildable("its head is too long");
  return parseHead(await collect(form.take(length)));
};

/** Reads length, SHA-256 and references of the original without building it. */
export const readCompactHead = async (form: Bytes): Promise<CompactHead> => {
  const source = cursor(form);
  try {
    return await takeHead(source);
  } finally {
    await source.close();
  }
};

/** Writes a file as the lines of Base64 that the original held. The last line gets no line end. */
async function* encodeLines(file: AsyncIterable<Uint8Array>, { width, eol }: Part): AsyncGenerator<Uint8Array> {
  let column = 0;
  const wrap = (bytes: Buffer) => {
    const text = Buffer.from(bytes.toString("base64"), "latin1");
    const lines = Buffer.allocUnsafe(text.length + Math.ceil((column + text.length) / width) * eol);
    let to = 0;
    for (let from = 0; from < text.length; ) {
      if (column === width) {
        if (eol === 2) lines[to++] = 13;
        lines[to++] = 10;
        column = 0;
      }
      const end = Math.min(text.length, from + width - column);
      to += text.copy(lines, to, from, end);
      column += end - from;
      from = end;
    }
    return lines.subarray(0, to);
  };
  // Three bytes give four characters: up to two bytes wait for the next chunk.
  let waiting = Buffer.alloc(0);
  for await (const chunk of file) {
    const bytes = waiting.length > 0 ? Buffer.concat([waiting, chunk]) : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    const whole = bytes.length - (bytes.length % 3);
    waiting = Buffer.from(bytes.subarray(whole));
    if (whole > 0) yield wrap(bytes.subarray(0, whole));
  }
  if (waiting.length > 0) yield wrap(waiting);
}

/** Yields a stored file and fails as soon as it is not the file that the reference names. */
async function* checkedFile(part: Part, files: StoredFiles): AsyncGenerator<Uint8Array> {
  const file = files.get(part.sha256);
  if (!file || file.size !== part.size) throw unbuildable("an attachment is missing");
  const hash = new Bun.CryptoHasher("sha256");
  let size = 0;
  try {
    for await (const chunk of file.read()) {
      size += chunk.byteLength;
      if (size > part.size) throw unbuildable("an attachment was changed");
      hash.update(chunk);
      yield chunk;
    }
  } catch (error) {
    // The file is known, but its content is gone. An outage of the storage has another code and can pass.
    if (errorCode(error) === "MAIL_BLOB_MISSING" || errorCode(error) === "MAIL_BLOB_INCOMPLETE")
      throw unbuildable("an attachment is missing", error);
    throw error;
  }
  if (size !== part.size || hash.digest("hex") !== part.sha256) throw unbuildable("an attachment was changed");
}

async function* unpack(packed: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
  const zstd = createZstdDecompress({ params: { [zlib.ZSTD_d_windowLogMax]: WINDOW_LOG_LIMIT } });
  const source = Readable.from(packed, { highWaterMark: 1 });
  let sourceError: unknown;
  source.on("error", (error) => {
    sourceError ??= error;
    zstd.destroy(error);
  });
  source.pipe(zstd);
  try {
    yield* zstd;
  } catch (error) {
    throw sourceError ?? unbuildable("it cannot be unpacked", error);
  } finally {
    source.destroy();
    zstd.destroy();
  }
}

/**
 * Builds the original as a stream. It never holds more than a few chunks. The stream fails, instead of ending, unless the
 * SHA-256 of everything it gave is the one of the original: a consumer has the original only once the stream has ended.
 */
export async function* putTogether(form: Bytes, files: StoredFiles, signal?: AbortSignal): AsyncGenerator<Uint8Array> {
  const source = cursor(form);
  const { length, sha256, parts } = await takeHead(source).catch(async (error: unknown) => {
    await source.close();
    throw error;
  });
  const rest = cursor(unpack(source.remaining()));
  const hash = new Bun.CryptoHasher("sha256");
  async function* original() {
    let position = 0;
    for (const part of parts) {
      yield* rest.take(part.start - position);
      yield* encodeLines(checkedFile(part, files), part);
      position = part.start + part.length;
    }
    yield* rest.take(length - position);
  }
  try {
    for await (const chunk of original()) {
      signal?.throwIfAborted();
      hash.update(chunk);
      yield chunk;
    }
    if (!(await rest.atEnd())) throw unbuildable("it holds more than the original");
    if (hash.digest("hex") !== sha256) throw unbuildable("its content was changed");
  } finally {
    await rest.close();
    await source.close();
  }
}

/** One run of Base64 lines that began after a blank line and may be the body of an attachment. */
type Run = {
  start: number;
  /** After the last character that belongs to the run. */
  end: number;
  characters: number;
  /** 0 until the first line ended. */
  width: number;
  /** 0 until a second line began. */
  eol: 0 | 1 | 2;
  lastEol: 1 | 2;
  /** A line shorter than the others, or padding, came: only the end of the run may follow. */
  complete: boolean;
  size: number;
  hash: Bun.CryptoHasher;
};

/**
 * Finds the bodies that can leave a message. It does not read the MIME structure, which damaged messages get wrong in many
 * ways: every body begins after a blank line, and a run of Base64 lines counts only when its content is an attachment that
 * Mail stored for this message. Every block of a run is decoded and encoded again and must give the same characters.
 */
const findParts = (files: StoredFiles) => {
  const parts: Part[] = [];
  const block = Buffer.allocUnsafe(BASE64_BLOCK);
  let filled = 0;
  let position = 0;
  let column = 0;
  let afterCr = false;
  let afterBlank = false;
  let run: Run | null = null;

  const decodeBlock = (current: Run): boolean => {
    const text = block.toString("latin1", 0, filled);
    const bytes = Buffer.from(text, "base64");
    if (bytes.toString("base64") !== text) return false;
    current.hash.update(bytes);
    current.size += bytes.length;
    current.complete ||= bytes.length < (filled / 4) * 3;
    filled = 0;
    return true;
  };
  const closeRun = (current: Run) => {
    run = null;
    if (current.characters * 0.75 < MIN_PART_BYTES || !decodeBlock(current)) return;
    const sha256 = current.hash.digest("hex");
    if (files.get(sha256)?.size !== current.size || parts.length >= PART_LIMIT) return;
    const { start, end, width, size, characters } = current;
    if (size < MIN_PART_BYTES || (width || characters) < MIN_WIDTH) return;
    parts.push({ start, length: end - start, width: width || characters, eol: current.eol || 2, size, sha256 });
  };
  /** Characters of one line, without its line end. */
  const text = (bytes: Buffer) => {
    if (column === 0) {
      if (afterBlank && !run) {
        run = {
          start: position,
          end: position,
          characters: 0,
          width: 0,
          eol: 0,
          lastEol: 2,
          complete: false,
          size: 0,
          hash: new Bun.CryptoHasher("sha256"),
        };
        filled = 0;
      } else if (run) {
        // A boundary begins with "-", which Base64 does not know.
        if (run.complete || bytes[0] === 45) closeRun(run);
        else if (run.eol !== 0 && run.eol !== run.lastEol) run = null;
        else run.eol = run.lastEol;
      }
      afterBlank = false;
    }
    column += bytes.length;
    if (run && run.width > 0 && column > run.width) run = null;
    for (let from = 0; run && from < bytes.length; ) {
      if (filled === BASE64_BLOCK && (!decodeBlock(run) || run.complete)) {
        run = null;
        break;
      }
      const copied = bytes.copy(block, filled, from);
      filled += copied;
      from += copied;
      run.characters += copied;
    }
    position += bytes.length;
    if (run) run.end = position;
  };
  const lineEnd = (eol: 1 | 2) => {
    if (column === 0) {
      if (run) closeRun(run);
      afterBlank = true;
    } else if (run) {
      run.lastEol = eol;
      if (run.width === 0) run.width = column;
      else if (column < run.width) run.complete = true;
    }
    column = 0;
    position += eol;
  };
  const CARRIAGE_RETURN = Buffer.from([13]);

  return {
    parts,
    add(chunk: Uint8Array) {
      const bytes = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      for (let from = 0; from < bytes.length; ) {
        const lf = bytes.indexOf(10, from);
        const to = lf < 0 ? bytes.length : lf;
        // A CR belongs to the line end only when LF follows, which can be in the next chunk.
        if (afterCr && lf !== from) text(CARRIAGE_RETURN);
        const crlf = lf !== from ? bytes[to - 1] === 13 : afterCr;
        afterCr = lf < 0 && crlf;
        const end = crlf && to > from ? to - 1 : to;
        if (end > from) text(bytes.subarray(from, end));
        if (lf < 0) break;
        lineEnd(crlf ? 2 : 1);
        from = lf + 1;
      }
    },
    end() {
      if (afterCr) text(CARRIAGE_RETURN);
      if (run) closeRun(run);
      return parts;
    },
  };
};

/** Cuts chunks of any size into pieces of {@link COMPACT_PIECE_BYTES}. Only the last one is shorter. */
const intoPieces = async (chunks: AsyncIterable<Uint8Array>): Promise<Uint8Array[]> => {
  const pieces: Uint8Array[] = [];
  let piece = Buffer.allocUnsafeSlow(COMPACT_PIECE_BYTES);
  let filled = 0;
  for await (const chunk of chunks) {
    for (let from = 0; from < chunk.byteLength; ) {
      if (filled === piece.length) {
        pieces.push(piece);
        piece = Buffer.allocUnsafeSlow(COMPACT_PIECE_BYTES);
        filled = 0;
      }
      const taken = chunk.subarray(from, from + piece.length - filled);
      piece.set(taken, filled);
      filled += taken.byteLength;
      from += taken.byteLength;
    }
  }
  // A copy: the last piece of a small message must not keep a whole buffer alive.
  pieces.push(new Uint8Array(piece.subarray(0, filled)));
  return pieces;
};

/** The original without its cut parts. */
async function* withoutParts(original: AsyncIterable<Uint8Array>, parts: readonly Part[]): AsyncGenerator<Uint8Array> {
  let position = 0;
  let next = 0;
  for await (const chunk of original) {
    const end = position + chunk.byteLength;
    let from = position;
    while (from < end) {
      const part = parts[next];
      if (part && from >= part.start) {
        from = Math.min(end, part.start + part.length);
        if (from === part.start + part.length) next += 1;
        else break;
        continue;
      }
      const to = Math.min(end, part?.start ?? end);
      yield chunk.subarray(from - position, to - position);
      from = to;
    }
    position = end;
  }
}

async function* pack(head: CompactHead, original: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
  const { length, sha256, parts } = head;
  const bytes = Buffer.from(
    JSON.stringify({ length, sha256, parts: parts.map((part) => [part.start, part.length, part.width, part.eol, part.size, part.sha256]) }),
  );
  const prelude = Buffer.alloc(PRELUDE_BYTES);
  MAGIC.copy(prelude);
  prelude[MAGIC.length] = COMPACT_SOURCE_VERSION;
  prelude.writeUInt32LE(bytes.length, 4);
  yield prelude;
  yield bytes;
  const zstd = createZstdCompress({
    params: { [zlib.ZSTD_c_compressionLevel]: LEVEL },
    // Knowing the size keeps the tables, and with them the work for a small message, small.
    pledgedSrcSize: parts.reduce((left, part) => left - part.length, length),
  });
  const source = Readable.from(withoutParts(original, parts), { highWaterMark: 1 });
  source.on("error", (error) => zstd.destroy(error));
  source.pipe(zstd);
  try {
    yield* zstd;
  } finally {
    source.destroy();
    zstd.destroy();
  }
}

export type CompactSource = {
  length: number;
  sha256: string;
  /** How many attachments left the message. */
  parts: number;
  /** The form, cut for storage. */
  pieces: Uint8Array[];
};

/**
 * Builds the compact form of a message. `original` is read several times. A part that does not come back byte for byte
 * stays in, whatever is wrong with the message. Before the form is returned, the original is built from it and from the
 * stored files once, and must have the length and the SHA-256 of `original`.
 */
export const takeApart = async (
  original: () => AsyncIterable<Uint8Array>,
  files: StoredFiles,
  signal?: AbortSignal,
): Promise<CompactSource> => {
  const search = findParts(files);
  const hash = new Bun.CryptoHasher("sha256");
  let length = 0;
  for await (const chunk of original()) {
    signal?.throwIfAborted();
    length += chunk.byteLength;
    hash.update(chunk);
    if (files.size > 0) search.add(chunk);
  }
  const sha256 = hash.digest("hex");
  const build = async (parts: Part[]): Promise<CompactSource> => {
    const pieces = await intoPieces(pack({ length, sha256, parts }, original()));
    // Reading to the end compares the length and the SHA-256.
    for await (const _chunk of putTogether(pieces, files, signal)) signal?.throwIfAborted();
    return { length, sha256, parts: parts.length, pieces };
  };
  const parts = search.end();
  try {
    return await build(parts);
  } catch (error) {
    // A stored file that is gone or was changed must not cost the message: then every part stays in.
    if (parts.length === 0 || !isUnbuildableSource(error)) throw error;
    return build([]);
  }
};
