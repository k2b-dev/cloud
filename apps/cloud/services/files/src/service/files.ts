import { ObjectWriteError, sql } from "@k2b/cloud";
import { coreSettings, logger } from "@k2b/cloud/services";
import { withNetworkDeadline } from "@k2b/cloud/services/network-transport";
import { fail, ok, type Result } from "@k2b/stdlib";
import { type Entry, MAX_REQUEST_BYTES } from "../contracts";
import { canonicalId, requireEntries, type StorageCaller, type TreeEntry } from "../permissions";
import { changeEntries } from "./access";
import { activityOfOne, entryState } from "./activity";
import {
  ANSWER_MS,
  announceContent,
  type ContentStore,
  claimContent,
  contentKey,
  contentStore,
  noAnswer,
  PIECE_BYTES,
  PIECES_AHEAD,
} from "./contents";
import { placeIn, presentEntry, written } from "./entries";
import { createFingerprint } from "./fingerprint";
import { refuse } from "./messages";
import { entryName } from "./names";

const log = logger("files:contents");

/** The bytes of a request as they arrive, and how many the sender announced. */
export type Incoming = { body: ReadableStream<Uint8Array> | null; length: number | null };
type StoredContent = { contentId: string; size: number; fingerprint: string };
/** The content of one version, to be read in any part. Nothing of the database is held while it is read. */
export type FileContent = {
  name: string;
  versionId: string;
  size: number;
  /** Fails before the first byte when object storage does not answer. */
  read(range: { start: number; endExclusive: number }): Promise<Result<ReadableStream<Uint8Array>>>;
};

/** The largest file that one request can bring now. */
const sizeLimit = async () => Math.min(MAX_REQUEST_BYTES, await coreSettings.get<number>("storage.max_object_bytes"));

/**
 * Brings a content completely into object storage, before anything in the database names it. Object storage checks the
 * SHA-256 of every request it gets, and the size is compared here with what arrived and with what was announced. Holds
 * no connection to the database while the bytes flow.
 */
const receive = async (
  caller: StorageCaller,
  contentId: string,
  incoming: Incoming,
  limit: number,
  contents: ContentStore,
): Promise<Result<StoredContent>> => {
  const fingerprint = createFingerprint();
  const reader = (incoming.body ?? new Blob([]).stream()).getReader();
  let broken = false;
  const source = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const next = await reader.read().catch((error: unknown) => {
          broken = true;
          throw error;
        });
        if (next.done) return controller.close();
        fingerprint.add(next.value);
        controller.enqueue(next.value);
      },
      cancel: (reason) => reader.cancel(reason),
    },
    { highWaterMark: 0 },
  );
  const file = contents.file(contentKey(contentId));
  let stored: number;
  try {
    await file.write(source, { type: "application/octet-stream", maxBytes: limit, signal: caller.signal });
    stored = (await withNetworkDeadline(contents.answerMs ?? ANSWER_MS, caller.signal, noAnswer(), (signal) => file.stat({ signal }))).size;
  } catch (error) {
    if (error instanceof ObjectWriteError && error.code === "storage_write_too_large")
      return refuse(caller.locale, "TOO_LARGE", { bytes: limit });
    if (broken || caller.signal?.aborted) return refuse(caller.locale, "INCOMPLETE");
    log.error("Storing the content of a file failed", { error });
    return refuse(caller.locale, "STORE_UNAVAILABLE");
  }
  const { size, fingerprint: value } = fingerprint.finish();
  if (caller.signal?.aborted || stored !== size || (incoming.length !== null && incoming.length !== size))
    return refuse(caller.locale, "INCOMPLETE");
  return ok({ contentId, size, fingerprint: value });
};

/**
 * The one way a content arrives: receives it, and has `store` write the version that names it, into the folder or the file
 * the caller was admitted to. Whatever ends this without a version, the content is noted for its deletion again, because
 * the first note may be gone by then. One note too many does no harm: a content that a version uses stays.
 */
const upload = async (
  caller: StorageCaller,
  admitted: TreeEntry,
  incoming: Incoming,
  contents: ContentStore,
  store: (tx: typeof sql, target: TreeEntry, content: StoredContent) => Promise<Result<Entry>>,
): Promise<Result<Entry>> => {
  const limit = await sizeLimit();
  if (incoming.length !== null && incoming.length > limit) return refuse(caller.locale, "TOO_LARGE", { bytes: limit });
  const contentId = crypto.randomUUID();
  await announceContent(contentId);
  let stored = false;
  try {
    const content = await receive(caller, contentId, incoming, limit, contents);
    if (!content.ok) return content;
    const result = await changeEntries(
      caller,
      [{ id: admitted.id, minimum: "write", lock: "adds" }],
      async (tx, [target]) => (target ? store(tx, target, content.data) : refuse(caller.locale, "NOT_FOUND")),
      [admitted],
    );
    stored = result.ok;
    return result;
  } finally {
    if (!stored)
      await announceContent(contentId).catch((error: unknown) => {
        log.error("Noting the content of an ended upload for its deletion failed; only its first note is left", { contentId, error });
      });
  }
};

/** Creates a file with its first version. A name that exists is refused, before any byte is stored when it is known then. */
export const createFile = async (
  caller: StorageCaller,
  folderId: string,
  input: { name: string },
  incoming: Incoming,
  contents = contentStore,
): Promise<Result<Entry>> => {
  const name = entryName(input.name, caller.locale);
  if (!name.ok) return name;
  const admitted = await requireEntries(caller, [{ id: folderId, minimum: "write" }]);
  if (!admitted.ok) return admitted;
  const [seen] = admitted.data;
  if (!seen) return refuse(caller.locale, "NOT_FOUND");
  const expected = await placeIn(sql, caller.locale, seen, { name: name.data });
  if (!expected.ok) return expected;
  return upload(caller, seen, incoming, contents, async (tx, folder, { contentId, size, fingerprint }) => {
    const place = await placeIn(tx, caller.locale, folder, { name: name.data });
    if (!place.ok) return place;
    const [id, versionId] = [Bun.randomUUIDv7(), Bun.randomUUIDv7()];
    const file = { id, storage_id: folder.storage_id, parent_id: folder.id, name: name.data, version_id: versionId };
    // Without the content nothing of this is stored, because the refusal below undoes it.
    const [stored] = await tx<{ created_at: Date }[]>`
      WITH content AS (${claimContent(contentId)}),
      file AS (
        INSERT INTO files.entries (id, storage_id, parent_id, name, version_id)
        SELECT ${id}::uuid, ${file.storage_id}::uuid, ${file.parent_id}::uuid, ${file.name}, ${versionId}::uuid FROM content
      ),
      noted AS (${activityOfOne(caller.authority, { storageId: file.storage_id, action: "file.created", entryId: id, after: entryState(file) })})
      INSERT INTO files.versions (entry_id, id, content_id, size, fingerprint)
      SELECT ${id}::uuid, ${versionId}::uuid, content_id, ${size}::bigint, decode(${fingerprint}, 'hex') FROM content RETURNING created_at`;
    if (!stored) return refuse(caller.locale, "EXPIRED");
    const { created_at } = stored;
    return ok(presentEntry({ ...file, created_at, content_id: contentId, size, fingerprint, version_created_at: created_at }));
  });
};

/** The answer to somebody who has not seen the current version, with that version. */
const versionConflict = (locale: string, current: Entry): Result<never> => {
  const refused = refuse(locale, "VERSION_CONFLICT");
  return refused.ok ? refused : fail({ ...refused.error, params: { current: current.version } });
};

/**
 * Gives a file new content. The caller names the version they have seen. When the file has another one by now, nothing
 * changes and the answer carries the current version. Of two at the same moment, the second waits for the first in the
 * one row they both change, and then finds another version there.
 */
export const replaceFile = async (
  caller: StorageCaller,
  id: string,
  input: { version: string },
  incoming: Incoming,
  contents = contentStore,
): Promise<Result<Entry>> => {
  const admitted = await requireEntries(caller, [{ id, minimum: "write" }]);
  if (!admitted.ok) return admitted;
  const [seen] = admitted.data;
  if (!seen?.version_id) return refuse(caller.locale, "NOT_A_FILE");
  const expected = canonicalId(input.version);
  if (seen.version_id !== expected) return versionConflict(caller.locale, presentEntry(seen));
  return upload(caller, seen, incoming, contents, async (tx, file, { contentId, size, fingerprint }) => {
    const versionId = Bun.randomUUIDv7();
    const before = entryState({ ...file, version_id: expected });
    const after = entryState({ ...file, version_id: versionId });
    // When it does not replace anything, the refusals below undo the rest.
    const [stored] = await tx<{ claimed: boolean; replaced_at: Date | null }[]>`
      WITH content AS (${claimContent(contentId)}),
      version AS (
        INSERT INTO files.versions (entry_id, id, content_id, size, fingerprint)
        SELECT ${file.id}::uuid, ${versionId}::uuid, content_id, ${size}::bigint, decode(${fingerprint}, 'hex') FROM content RETURNING created_at
      ),
      file AS (
        UPDATE files.entries SET version_id = ${versionId}::uuid
        WHERE id = ${file.id}::uuid AND version_id = ${expected}::uuid AND EXISTS (SELECT 1 FROM content) RETURNING id
      ),
      noted AS (${activityOfOne(caller.authority, { storageId: file.storage_id, action: "file.replaced", entryId: file.id, before, after })})
      SELECT EXISTS (SELECT 1 FROM content) AS claimed, (SELECT version.created_at FROM version, file) AS replaced_at`;
    if (!stored?.claimed) return refuse(caller.locale, "EXPIRED");
    if (!stored.replaced_at) {
      const now = await written(tx, file.id);
      return now.ok ? versionConflict(caller.locale, now.data) : now;
    }
    const version = { version_id: versionId, content_id: contentId, size, fingerprint, version_created_at: stored.replaced_at };
    return ok(presentEntry({ ...file, ...version }));
  });
};

/**
 * A part of a content, from object storage piece by piece. Each piece comes completely, within its own time, before the
 * reader gets any of it, and the next ones while they still take it. So no connection to object storage waits for a person,
 * and nothing limits how long the person takes. The first piece is there before this returns, so an object storage that
 * does not answer is an error and not half a download.
 */
const inPieces = async (
  contents: ContentStore,
  contentId: string,
  { start, endExclusive }: { start: number; endExclusive: number },
  signal: AbortSignal | undefined,
): Promise<ReadableStream<Uint8Array>> => {
  const file = contents.file(contentKey(contentId));
  const over = new AbortController();
  const wanted = signal ? AbortSignal.any([signal, over.signal]) : over.signal;
  const pieces: Promise<Uint8Array>[] = [];
  let from = start;
  const request = (ahead: number) => {
    for (; pieces.length < ahead && from < endExclusive; from += PIECE_BYTES) {
      const range = { start: from, endExclusive: Math.min(from + PIECE_BYTES, endExclusive) };
      const piece = withNetworkDeadline(contents.answerMs ?? ANSWER_MS, wanted, noAnswer(), (signal) =>
        new Response(file.stream({ range, signal })).bytes(),
      );
      // Its failure is heard when its turn comes, and until then nobody waits for it.
      piece.catch(() => {});
      pieces.push(piece);
    }
  };
  request(1);
  await pieces[0];
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          const piece = await pieces.shift();
          request(PIECES_AHEAD);
          if (piece) controller.enqueue(piece);
          if (pieces.length === 0) controller.close();
        } catch (error) {
          over.abort(error);
          throw error;
        }
      },
      cancel: (reason) => over.abort(reason),
    },
    { highWaterMark: 0 },
  );
};

/** The current content of a file. Every read of it passes through Cloud, so no address exists that outlives a permission. */
export const openFile = async (caller: StorageCaller, id: string, contents = contentStore): Promise<Result<FileContent>> => {
  const found = await requireEntries(caller, [{ id, minimum: "read" }]);
  if (!found.ok) return found;
  const [file] = found.data;
  if (!file?.version_id || !file.content_id || file.name === null || file.size === null) return refuse(caller.locale, "NOT_A_FILE");
  const { version_id: versionId, content_id: contentId, name, size } = file;
  return ok({
    name,
    versionId,
    size,
    async read(range) {
      try {
        return ok(await inPieces(contents, contentId, range, caller.signal));
      } catch (error) {
        if (!caller.signal?.aborted) log.error("Reading the content of a file failed", { fileId: id, versionId, error });
        return refuse(caller.locale, "CONTENT_UNAVAILABLE");
      }
    },
  });
};
