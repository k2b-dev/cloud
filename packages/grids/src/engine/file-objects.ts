import { FILE_CHUNK, FILE_HASH } from "./files";
import { type FileObjects, GridsDbError } from "./store";

export type Attachment = { sha256: string; size: number };
export const incompleteFile = () => new GridsDbError("The attachment does not match its stored content.", "file_incomplete");

export function checkAttachment(input: Attachment) {
  if (!FILE_HASH.test(input.sha256) || !Number.isSafeInteger(input.size) || input.size < 0) throw incompleteFile();
}

/** One object read, the same bounded access checkpoints as an archive. Withhold the last block until the hash agrees. */
export async function* verifiedBlocks(objects: FileObjects, id: string, file: Attachment, signal?: AbortSignal) {
  checkAttachment(file);
  signal?.throwIfAborted();
  const hash = new Bun.CryptoHasher("sha256");
  let length = 0;
  let block = new Uint8Array(Math.min(file.size, FILE_CHUNK));
  let filled = 0;
  const reader = objects.stream(id, file.size, signal).getReader();
  try {
    for (;;) {
      signal?.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      if (length + value.byteLength > file.size) throw incompleteFile();
      hash.update(value);
      for (let offset = 0; offset < value.byteLength; ) {
        const take = Math.min(block.length - filled, value.byteLength - offset);
        block.set(value.subarray(offset, offset + take), filled);
        offset += take;
        filled += take;
        length += take;
        if (filled === block.length && length < file.size) {
          yield block;
          block = new Uint8Array(Math.min(FILE_CHUNK, file.size - length));
          filled = 0;
        }
      }
    }
    signal?.throwIfAborted();
    if (length !== file.size || hash.digest("hex") !== file.sha256) throw incompleteFile();
    yield block;
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof GridsDbError) throw error;
    throw new GridsDbError("The attachment could not be read. Try again.", "unavailable");
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/** A successful PUT alone cannot authorise publication. A lost reply leaves a fresh id for the orphan sweep. */
export async function putVerified(
  objects: FileObjects,
  file: Attachment,
  bytes: Uint8Array | ReadableStream<Uint8Array>,
  signal?: AbortSignal,
) {
  checkAttachment(file);
  signal?.throwIfAborted();
  try {
    const id = await objects.put(bytes, file.size, signal);
    for await (const _ of verifiedBlocks(objects, id, file, signal)) {
      // Read through the last block and its integrity check.
    }
    return id;
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof GridsDbError) throw error;
    throw new GridsDbError("Object storage could not verify the attachment. Try again.", "unavailable");
  } finally {
    if (bytes instanceof ReadableStream && !bytes.locked) await bytes.cancel().catch(() => undefined);
  }
}
