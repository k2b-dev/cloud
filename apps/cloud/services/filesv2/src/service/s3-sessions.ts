import { ObjectWriteError, sql, storage } from "@k2b/cloud";
import { coreSettings, purposeSecretCipher } from "@k2b/cloud/services";
import { publicCloudOrigin } from "@k2b/cloud/shared";
import {
  FilegateError,
  type Node,
  type Session,
  type SessionCreated,
  type SessionCreateOptions,
  type SessionLease,
  type SessionLeaseRequest,
  type SessionSegmentPage,
  type SessionState,
  type SessionStatus,
  type WriteOptions,
} from "@k2b/filegate";
import { z } from "zod";
import { MIN_UPLOAD_BYTES_PER_SECOND } from "../upload-transfer";
import { postponeObjectDeletion, type S3Objects, scheduleObjectDeletions } from "./s3-objects";
import { PlaceLostError, receiveInto, transferRoom } from "./transfer-room";

/**
 * Browser uploads into S3 storage speak Filegate's session protocol, so the browser code stays one: the session's lease
 * URL points at Cloud, each segment becomes one part of an S3 multipart upload, and the commit publishes the object as
 * the file's new revision.
 */

const MiB = 1024 ** 2;
/** Every segment but the last has this size; 10 GiB files need 1,280 of them, far below S3's 10,000 parts. */
export const S3_SEGMENT_BYTES = 8 * MiB;
/** A segment is in memory twice while it goes to the object store: here, and as the body of that request. */
const SEGMENT_COPIES = 2;
/**
 * Memory for segments in this process. Visitors have a room of their own, so whatever they do, signed-in people, service
 * accounts and agents keep theirs. A segment that finds no room is refused, and the browser sends it again.
 */
export const UPLOAD_ROOM_BYTES = {
  signedIn: 24 * SEGMENT_COPIES * S3_SEGMENT_BYTES,
  visitors: 16 * SEGMENT_COPIES * S3_SEGMENT_BYTES,
};
const rooms = { signedIn: transferRoom(UPLOAD_ROOM_BYTES.signedIn), visitors: transferRoom(UPLOAD_ROOM_BYTES.visitors) };
/** The browser sends one segment after the other. Two more places are for tries whose lost connection still hangs here. */
export const SEGMENTS_AT_ONCE = 3;
/** The browser gives up a segment after the same time, see `requestDeadline` in `upload-transfer.ts`. */
const segmentDeadline = (bytes: number) => 60_000 + (bytes / MIN_UPLOAD_BYTES_PER_SECOND) * 1000;
/**
 * How many requests an upload may make at once: 60, and two for each segment. One run takes a request for the state, one
 * for each 1,000 received segments, and one for each segment. A lost connection costs at most five: three tries of a
 * segment, then the state and the received segments again; so 60 are enough for ten of them. That is 62 for 1 byte and
 * for 8 MiB (3 are needed), 316 for 1 GiB (130), and 2,620 for 10 GiB (1,282).
 */
const REQUESTS = { always: 60, perSegment: 2 };
/**
 * Used requests come back one by one after this time. An upload that used up its requests goes on with 20 in a minute, as
 * many as a whole address had before. So a person can always finish, and somebody who repeats without end gets no further.
 */
const REQUEST_RETURNS_SECONDS = 3;
/** How long a client is asked to pause: enough requests come back for a new run to send most of them as segments. */
const PAUSE_SECONDS = 60;
/** An open session lives this long after its last segment, so a slow line can finish a large file. */
const SESSION_IDLE_SECONDS = 24 * 60 * 60;
/** Finished sessions answer status and commit retries this long, like Filegate's creation keys. */
const TERMINAL_RETENTION_DAYS = 7;
const LEASE_SECONDS = { default: 300, max: 3600 };
const SWEEP_BATCH = 100;

export type SessionPublish = (
  path: string,
  object: { revisionId: string; objectKey: string; size: number; sha256: string | null; type?: string; metadata?: Record<string, unknown> },
  options: Pick<WriteOptions, "precondition" | "onConflict">,
  // Runs inside the publishing transaction, so the session and the file change together.
  published: (tx: typeof sql, node: Node) => Promise<void>,
) => Promise<Node>;

type SessionRow = {
  id: string;
  root: string;
  path: string;
  size: string | number;
  chunk_size: number;
  options: WriteOptions;
  object_key: string;
  upload_id: string | null;
  state: SessionState;
  result: Node | null;
  expires_at: Date;
  terminal_at: Date | null;
  received: string | number;
  uploaded: number;
};
type Sender = { visitor: boolean; group: string };

const fail = (status: number, code: string, message: string) => new FilegateError(status, code, message);
const sessionNotFound = () => fail(404, "not_found", "Upload session does not exist.");
const tooLarge = () => fail(413, "limit_exceeded", "File is too large.");
const segmentCount = (size: number, chunk: number) => Math.ceil(size / chunk);
const segmentSize = (row: SessionRow, index: number) => Math.min(row.chunk_size, Number(row.size) - index * row.chunk_size);
const stateOf = (row: SessionRow): SessionState => (row.state === "open" && row.expires_at.getTime() <= Date.now() ? "expired" : row.state);
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const status = (row: SessionRow): SessionStatus => ({
  id: row.id,
  root: row.root,
  size: Number(row.size),
  chunkSize: row.chunk_size,
  expires: row.expires_at.toISOString(),
  state: stateOf(row),
  uploadedSegments: row.uploaded,
  received: Number(row.received),
  ...(row.terminal_at
    ? {
        terminalAt: row.terminal_at.toISOString(),
        retainUntil: new Date(row.terminal_at.getTime() + TERMINAL_RETENTION_DAYS * 86_400_000).toISOString(),
      }
    : {}),
});
const session = (row: SessionRow): Session => ({
  ...status(row),
  path: row.path,
  options: row.options,
  ...(row.result ? { result: row.result } : {}),
});

async function read(root: string, id: string): Promise<SessionRow> {
  if (!ID.test(id)) throw sessionNotFound();
  const [row] = await sql<SessionRow[]>`
    SELECT s.*, coalesce(t.received, 0)::text AS received, coalesce(t.uploaded, 0)::int AS uploaded
    FROM filesv2.s3_upload_sessions s
    LEFT JOIN LATERAL (
      SELECT sum(size) AS received, count(*) AS uploaded FROM filesv2.s3_upload_segments WHERE session_id = s.id
    ) t ON true
    WHERE s.id = ${id} AND s.root = ${root}`;
  if (!row) throw sessionNotFound();
  return row;
}

/** The write options a session keeps and reports; lease and creation fields are not part of them. */
const writeOptions = (options: SessionCreateOptions): WriteOptions => {
  const { idempotencyKey: _key, expiresIn: _expires, allowAbort: _abort, ...rest } = options;
  return rest;
};

export async function createS3Session(
  root: string,
  objects: S3Objects,
  path: string,
  size: number,
  maxBytes: number,
  options: SessionCreateOptions = {},
): Promise<SessionCreated> {
  if (!Number.isSafeInteger(size) || size < 0) throw fail(400, "invalid_argument", "Invalid size.");
  if (size > maxBytes) throw tooLarge();
  const key = options.idempotencyKey;
  if (key !== undefined && (typeof key !== "string" || key.length < 1 || key.length > 200))
    throw fail(400, "invalid_argument", "Invalid idempotency key.");
  const lease = (row: SessionRow) =>
    stateOf(row) === "open" ? s3SessionLease(root, row.id, { expiresIn: options.expiresIn, allowAbort: options.allowAbort }) : undefined;
  if (key !== undefined) {
    const [known] = await sql<
      { id: string }[]
    >`SELECT id FROM filesv2.s3_upload_sessions WHERE root = ${root} AND idempotency_key = ${key}`;
    if (known) {
      const row = await read(root, known.id);
      if (row.path !== path || Number(row.size) !== size) throw fail(409, "idempotency_conflict", "Idempotency key names another upload.");
      const leased = await lease(row);
      return { session: session(row), ...(leased ? { lease: leased } : {}) };
    }
  }
  const id = crypto.randomUUID();
  const objectKey = `objects/${crypto.randomUUID()}`;
  // Queued before S3 knows the upload: a completed object whose publication never happens (a crash, an abort after
  // `complete`, a refused target) is deleted after the delay. Publication takes it off the queue.
  await scheduleObjectDeletions(sql, [objectKey]);
  // An empty file has no parts; its commit writes the empty object.
  const uploadId = size > 0 ? await objects.file(objectKey).upload.start() : null;
  const [inserted] = await sql<{ id: string }[]>`
    INSERT INTO filesv2.s3_upload_sessions (id, root, path, size, chunk_size, idempotency_key, options, object_key, upload_id, expires_at)
    VALUES (${id}, ${root}, ${path}, ${size}, ${S3_SEGMENT_BYTES}, ${key ?? null}, ${writeOptions(options)}, ${objectKey}, ${uploadId},
      now() + make_interval(secs => ${SESSION_IDLE_SECONDS}))
    ON CONFLICT (root, idempotency_key) DO NOTHING RETURNING id`;
  if (!inserted) {
    // A concurrent create with the same key won; end this upload and answer with that one.
    if (uploadId) await objects.file(objectKey).upload.abort(uploadId);
    return createS3Session(root, objects, path, size, maxBytes, options);
  }
  const row = await read(root, id);
  const leased = await lease(row);
  return { session: session(row), ...(leased ? { lease: leased } : {}) };
}

export const s3Session = async (root: string, id: string): Promise<Session> => session(await read(root, id));

export async function s3SessionSegments(root: string, id: string, after = -1, limit = 100): Promise<SessionSegmentPage> {
  if (!Number.isInteger(after) || after < -1 || after >= 10_000 || !Number.isInteger(limit) || limit < 1 || limit > 1000)
    throw fail(400, "invalid_argument", "Invalid segment page.");
  await read(root, id);
  const rows = await sql<{ index: number; hash: string }[]>`
    SELECT index, hash FROM filesv2.s3_upload_segments WHERE session_id = ${id} AND index > ${after}
    ORDER BY index LIMIT ${limit + 1}`;
  const items = rows.slice(0, limit);
  return { items, ...(rows.length > limit ? { next: items.at(-1)!.index } : {}) };
}

/** A lease is the session id and its rights, sealed with a key for this purpose only; nothing else opens a session. */
const leases = () => purposeSecretCipher("filesv2.s3-session.v1");
const LEASE_CONTEXT = "s3-session-lease";
const LeaseClaims = z.object({ session: z.string(), root: z.string(), until: z.number(), abort: z.boolean() });
type LeaseClaims = z.infer<typeof LeaseClaims>;

export async function s3SessionLease(root: string, id: string, options: SessionLeaseRequest = {}): Promise<SessionLease> {
  const seconds = options.expiresIn ?? LEASE_SECONDS.default;
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > LEASE_SECONDS.max)
    throw fail(400, "invalid_argument", "Invalid lease expiry.");
  const row = await read(root, id);
  if (stateOf(row) !== "open") throw fail(409, "session_closed", "Upload session is closed.");
  const until = Date.now() + seconds * 1000;
  const claims: LeaseClaims = { session: id, root, until, abort: options.allowAbort === true };
  const token = Buffer.from(leases().encrypt(JSON.stringify(claims), LEASE_CONTEXT)).toString("base64url");
  const origin = publicCloudOrigin(await coreSettings.get<string>("app.url"));
  return {
    url: `${origin}/api/filesv2/s3-sessions/${token}`,
    expires: new Date(until).toISOString(),
    operations: claims.abort ? ["status", "write", "abort"] : ["status", "write"],
  };
}

const openLease = (token: string): LeaseClaims | undefined => {
  if (token.length > 4096) return undefined;
  try {
    const parsed = LeaseClaims.safeParse(JSON.parse(leases().decrypt(Buffer.from(token, "base64url").toString("utf8"), LEASE_CONTEXT)));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
};

/** Whether a request brings a lease that Cloud sealed and that has not run out. It needs no database. */
export const isValidS3Lease = (token: string): boolean => (openLease(token)?.until ?? 0) > Date.now();

/** Uploads without requests left, until the next one comes back. Refusing them again needs no database. */
const paused = new Map<string, number>();
const pausedError = () => fail(429, "upload_requests", "This upload sent too many requests. The finished parts are kept.");

/**
 * Count one request against its upload and read the upload. `requests_until` is the time at which every used request has
 * come back; the row holds it, so all processes share it, a new lease does not change it, and it cannot get lost.
 */
async function countedRead(root: string, id: string, address: string): Promise<{ row: SessionRow; sender: Sender }> {
  if (!ID.test(id)) throw sessionNotFound();
  const now = Date.now();
  const again = paused.get(id);
  if (again !== undefined) {
    if (again > now) throw pausedError();
    paused.delete(id);
  }
  const at = new Date(now);
  const [row] = await sql<(SessionRow & { share_id: string | null; user_id: string | null })[]>`
    WITH counted AS (
      UPDATE filesv2.s3_upload_sessions
      SET requests_until = greatest(requests_until, ${at}::timestamptz) + make_interval(secs => ${REQUEST_RETURNS_SECONDS})
      WHERE id = ${id} AND root = ${root} AND (requests_until IS NULL OR requests_until <= ${at}::timestamptz + make_interval(
        secs => ${REQUEST_RETURNS_SECONDS} * (${REQUESTS.always - 1} + ${REQUESTS.perSegment} * ceil(size::float8 / chunk_size))))
      RETURNING *
    )
    SELECT s.*, coalesce(t.received, 0)::text AS received, coalesce(t.uploaded, 0)::int AS uploaded, u.share_id, u.user_id
    FROM counted s
    LEFT JOIN filesv2.uploads u ON u.id = s.idempotency_key
    LEFT JOIN LATERAL (
      SELECT sum(size) AS received, count(*) AS uploaded FROM filesv2.s3_upload_segments WHERE session_id = s.id
    ) t ON true`;
  if (!row) {
    // Either there is no such upload, or it has no requests left.
    await read(root, id);
    for (const [other, until] of paused) if (until <= now) paused.delete(other);
    paused.set(id, now + REQUEST_RETURNS_SECONDS * 1000);
    throw pausedError();
  }
  // The stored reservation says who started the upload. Without one that names a person, it counts as a visitor's.
  return {
    row,
    sender:
      row.user_id && !row.share_id
        ? { visitor: false, group: row.user_id }
        : { visitor: true, group: `${row.share_id ?? row.id} ${address}` },
  };
}

const errorResponse = (error: FilegateError, headers?: HeadersInit) =>
  Response.json({ error: error.code, message: error.message }, { status: error.status, headers });

/** The size segment `index` must have; only an open session takes one. */
function expectedSegment(row: SessionRow, index: number): number {
  if (stateOf(row) !== "open") throw fail(409, "session_closed", "Upload session is closed.");
  if (!Number.isInteger(index) || index < 0 || index >= segmentCount(Number(row.size), row.chunk_size))
    throw fail(400, "invalid_argument", "Invalid segment.");
  return segmentSize(row, index);
}

const segmentHash = (bytes: Uint8Array) => `sha256:${new Bun.CryptoHasher("sha256").update(bytes).digest("hex")}`;

/** One whole segment: hashed, sent to S3 as part `index + 1`, then recorded. */
async function storeSegment(
  row: SessionRow,
  index: number,
  bytes: Uint8Array,
  objects: S3Objects,
  signal: AbortSignal,
): Promise<SessionStatus> {
  const size = bytes.byteLength;
  const hash = segmentHash(bytes);
  const etag = await objects.file(row.object_key).upload.part(row.upload_id!, index + 1, bytes, { signal });
  const [updated] = await sql<{ received: string; uploaded: number; expires_at: Date }[]>`
    WITH segment AS (
      INSERT INTO filesv2.s3_upload_segments (session_id, index, size, hash, etag)
      VALUES (${row.id}, ${index}, ${size}, ${hash}, ${etag})
      ON CONFLICT (session_id, index) DO UPDATE SET hash = EXCLUDED.hash, etag = EXCLUDED.etag
    ), touched AS (
      UPDATE filesv2.s3_upload_sessions SET expires_at = now() + make_interval(secs => ${SESSION_IDLE_SECONDS})
      WHERE id = ${row.id} AND state = 'open' RETURNING expires_at
    )
    SELECT
      (SELECT coalesce(sum(size), 0) FROM filesv2.s3_upload_segments WHERE session_id = ${row.id} AND index <> ${index}) + ${size} AS received,
      (SELECT count(*)::int FROM filesv2.s3_upload_segments WHERE session_id = ${row.id} AND index <> ${index}) + 1 AS uploaded,
      (SELECT expires_at FROM touched) AS expires_at`;
  if (!updated?.expires_at) throw fail(409, "session_closed", "Upload session is closed.");
  return status({ ...row, received: updated.received, uploaded: updated.uploaded, expires_at: updated.expires_at });
}

/**
 * One segment that Cloud itself holds, such as a piece of a capability's stream. The caller has authorized the upload, so
 * the bytes go to the session without a lease and without a request to Cloud's own address.
 */
export async function writeS3Segment(
  root: string,
  id: string,
  index: number,
  bytes: Uint8Array,
  objects: S3Objects,
  signal: AbortSignal,
): Promise<SessionStatus> {
  const row = await read(root, id);
  const expected = expectedSegment(row, index);
  if (bytes.byteLength !== expected) throw fail(400, "invalid_argument", `Segment ${index} must hold ${expected} bytes.`);
  // With every segment here, a commit may have joined them and stopped before it published the file. The upload then takes
  // no segment again; the same bytes go on to the commit, which publishes the finished object.
  if (
    row.uploaded === segmentCount(Number(row.size), row.chunk_size) &&
    (
      await objects
        .file(row.object_key)
        .stat()
        .catch(() => null)
    )?.size === Number(row.size)
  ) {
    const [same] =
      await sql`SELECT 1 FROM filesv2.s3_upload_segments WHERE session_id = ${id} AND index = ${index} AND hash = ${segmentHash(bytes)}`;
    if (!same) throw fail(409, "idempotency_conflict", "This upload already holds other bytes.");
    return status(row);
  }
  try {
    return await storeSegment(row, index, bytes, objects, signal);
  } catch (error) {
    if (error instanceof ObjectWriteError) throw fail(503, "busy", "The object store did not take the segment.");
    throw error;
  }
}

const segmentsNow = new Map<string, number>();
const noRoom = () => fail(503, "upload_memory", "Too many uploads at the same time. The finished parts are kept.");

/** One segment from the upload link, read whole before it goes to S3. */
async function receiveSegment(
  row: SessionRow,
  sender: Sender,
  index: number,
  request: Request,
  objects: S3Objects,
): Promise<SessionStatus> {
  const expected = expectedSegment(row, index);
  const declared = request.headers.get("content-length");
  if (declared === null || !/^\d+$/.test(declared) || Number(declared) !== expected)
    throw fail(400, "invalid_argument", `Segment ${index} must hold ${expected} bytes.`);
  const others = segmentsNow.get(row.id) ?? 0;
  if (others >= SEGMENTS_AT_ONCE) throw noRoom();
  const place = (sender.visitor ? rooms.visitors : rooms.signedIn).enter(expected * SEGMENT_COPIES, sender.group);
  if (!place) throw noRoom();
  segmentsNow.set(row.id, others + 1);
  try {
    const bytes = await receiveInto(place, request.body, expected, segmentDeadline(expected));
    if (!bytes) throw fail(400, "invalid_argument", `Segment ${index} must hold ${expected} bytes.`);
    return await storeSegment(row, index, bytes, objects, request.signal);
  } catch (error) {
    if (error instanceof PlaceLostError) throw noRoom();
    throw error;
  } finally {
    place.leave();
    const left = (segmentsNow.get(row.id) ?? 1) - 1;
    if (left) segmentsNow.set(row.id, left);
    else segmentsNow.delete(row.id);
  }
}

/**
 * The session URL a browser holds. Its sealed lease is the only credential: no Cloud session, no cookie. GET answers the
 * status or a page of received segments, PUT stores one segment, DELETE ends the session when the lease allows it.
 */
export async function handleS3SessionRequest(
  token: string,
  request: Request,
  objects: S3Objects = storage,
  /** The network the request came from, as the gateway saw it; it only separates visitors of the same link. */
  address = "",
): Promise<Response> {
  const claims = openLease(token);
  if (!claims) return errorResponse(fail(401, "invalid_capability", "Upload link is invalid."));
  if (claims.until <= Date.now()) return errorResponse(fail(401, "expired_capability", "Upload link has expired."));
  try {
    const url = new URL(request.url);
    const { row, sender } = await countedRead(claims.root, claims.session, address);
    if (request.method === "GET") {
      if (url.searchParams.get("segments") === "1")
        return Response.json(
          await s3SessionSegments(
            claims.root,
            claims.session,
            Number(url.searchParams.get("after") ?? -1),
            Number(url.searchParams.get("limit") ?? 100),
          ),
        );
      return Response.json(status(row));
    }
    if (request.method === "PUT") {
      const index = url.searchParams.get("segment");
      if (index === null || !/^\d{1,5}$/.test(index)) throw fail(400, "invalid_argument", "Invalid segment.");
      return Response.json(await receiveSegment(row, sender, Number(index), request, objects));
    }
    if (request.method === "DELETE") {
      if (!claims.abort) throw fail(403, "forbidden", "This upload link cannot end the upload.");
      await abortS3Session(claims.root, claims.session, objects);
      return new Response(null, { status: 204 });
    }
    return errorResponse(fail(405, "method_not_allowed", "Method not allowed."), { allow: "GET, PUT, DELETE" });
  } catch (error) {
    if (error instanceof FilegateError)
      return errorResponse(
        error,
        error.status === 503 ? { "retry-after": "1" } : error.status === 429 ? { "retry-after": String(PAUSE_SECONDS) } : undefined,
      );
    if (error instanceof ObjectWriteError)
      return errorResponse(fail(503, "busy", "The object store did not take the segment."), { "retry-after": "1" });
    throw error;
  }
}

/**
 * Publish the uploaded parts as the file's new revision. A repeat after a lost answer returns the same node. The size
 * limit of now decides before S3 joins the parts, also when an earlier attempt did: a refusal deletes nothing, so it never
 * takes the object away from another commit of this session, and the upload can finish once the limit allows it.
 */
export async function commitS3Session(
  root: string,
  id: string,
  objects: S3Objects,
  maxBytes: number,
  publish: SessionPublish,
): Promise<Node> {
  const row = await read(root, id);
  if (row.state === "committed" && row.result) return row.result;
  if (stateOf(row) !== "open") throw fail(409, "session_closed", "Upload session is closed.");
  const size = Number(row.size);
  if (size > maxBytes) throw tooLarge();
  const parts = await sql<{ index: number; etag: string; size: number }[]>`
    SELECT index, etag, size FROM filesv2.s3_upload_segments WHERE session_id = ${id} ORDER BY index`;
  if (parts.length !== segmentCount(size, row.chunk_size) || parts.reduce((sum, part) => sum + part.size, 0) !== size)
    throw fail(409, "session_incomplete", "Upload session is incomplete.");
  const file = objects.file(row.object_key);
  // The queue row dates from the session's start; an upload that took longer than the deletion delay would let the
  // sweep delete the finished object before it is published.
  await postponeObjectDeletion(row.object_key);
  if (size === 0) await file.write(new Uint8Array(), { maxBytes: 1 });
  else
    try {
      await file.upload.complete(
        row.upload_id!,
        parts.map((part) => ({ partNumber: part.index + 1, etag: part.etag })),
        { maxBytes: size, size },
      );
    } catch (error) {
      if (error instanceof ObjectWriteError && error.code === "storage_write_too_large") throw tooLarge();
      // A completion whose answer was lost shows as an ended upload with the finished object in place.
      if (!(error instanceof ObjectWriteError) || (await file.stat().catch(() => null))?.size !== size) throw error;
    }
  const revisionId = row.object_key.slice("objects/".length);
  const ended = new Error("session ended meanwhile");
  try {
    return await publish(
      row.path,
      { revisionId, objectKey: row.object_key, size, sha256: null, metadata: row.options.metadata },
      row.options,
      async (tx, node) => {
        // Only an open session publishes: a concurrent commit or abort that ended it first rolls this one back.
        const [open] = await tx`UPDATE filesv2.s3_upload_sessions SET state = 'committed', result = ${node}, terminal_at = now()
          WHERE id = ${id} AND state = 'open' RETURNING id`;
        if (!open) throw ended;
      },
    );
  } catch (error) {
    // A concurrent commit of this session that published first (its entry then also refuses this one): same answer.
    const now = await read(root, id);
    if (now.state === "committed" && now.result) return now.result;
    if (error === ended) throw fail(409, "session_closed", "Upload session is closed.");
    // A refused publish (a changed or taken target) ends the session; its object stays queued for deletion.
    if (error instanceof FilegateError && error.status < 500)
      await sql`UPDATE filesv2.s3_upload_sessions SET state = 'aborted', terminal_at = now() WHERE id = ${id} AND state = 'open'`;
    throw error;
  }
}

export async function abortS3Session(root: string, id: string, objects: S3Objects): Promise<void> {
  const row = await read(root, id);
  if (row.state === "committed") throw fail(409, "session_closed", "Upload session is committed.");
  if (row.state !== "open") return;
  const end = row.upload_id ? await objects.file(row.object_key).upload.abort(row.upload_id) : "absent";
  // The session ends here in any case. Without `terminal_at` it still has an upload that S3 did not confirm as ended, so
  // maintenance ends it again and its parts do not stay in the bucket.
  const [ended] = await sql`
    UPDATE filesv2.s3_upload_sessions SET state = 'aborted', terminal_at = CASE WHEN ${end !== "unknown"} THEN now() END
    WHERE id = ${id} AND state = 'open' RETURNING id`;
  // A commit that published meanwhile wins; another end (an abort, an expiry) is the same outcome.
  if (!ended && (await read(root, id)).state === "committed") throw fail(409, "session_closed", "Upload session is committed.");
}

/**
 * Maintenance: end idle sessions in S3 and forget finished ones after their retention, in bounded batches. An upload
 * whose end S3 did not confirm stays for the next run; the operator's incomplete-upload cleanup is the backstop. A
 * finished session also stays while its reservation is open: Files may have stopped before it recorded the result, and the
 * session is then the only proof that the file arrived.
 */
export async function sweepS3Sessions(input: { signal: AbortSignal }, objects: S3Objects = storage) {
  const idle = await sql<{ id: string; object_key: string; upload_id: string | null }[]>`
    SELECT id, object_key, upload_id FROM filesv2.s3_upload_sessions
    WHERE (state = 'open' AND expires_at <= now()) OR (state = 'aborted' AND terminal_at IS NULL)
    ORDER BY expires_at LIMIT ${SWEEP_BATCH}`;
  let expired = 0;
  for (const row of idle) {
    if (input.signal.aborted) break;
    const end = row.upload_id ? await objects.file(row.object_key).upload.abort(row.upload_id) : "absent";
    if (end === "unknown") continue;
    await sql`UPDATE filesv2.s3_upload_sessions SET state = CASE state WHEN 'open' THEN 'expired' ELSE state END, terminal_at = now()
      WHERE id = ${row.id} AND terminal_at IS NULL AND state IN ('open', 'aborted')`;
    expired++;
  }
  const forgotten = await sql`
    DELETE FROM filesv2.s3_upload_sessions WHERE id IN (
      SELECT s.id FROM filesv2.s3_upload_sessions s
      WHERE s.terminal_at < now() - make_interval(days => ${TERMINAL_RETENTION_DAYS})
        AND NOT EXISTS (SELECT 1 FROM filesv2.uploads u WHERE u.id = s.idempotency_key AND u.state = 'open')
      ORDER BY s.terminal_at LIMIT ${SWEEP_BATCH}
    )`;
  return { expired, forgotten: forgotten.count };
}
