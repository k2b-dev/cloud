import { randomUUID } from "node:crypto";
import { redis } from "@k2b/cloud";
import { CODE_FILE_LIMITS } from "@k2b/cloud/code";
import { decryptSecret, encryptSecret } from "@k2b/cloud/services";
import { z } from "zod";
import { runBudgetKey } from "./budget";

/** One attempt of a run or of a chat job. Only its supervisor knows the credential; the store keeps the digest. */
export type PieceLease = { owner: string; generation: number; credentialDigest: string };
export type PieceRefusal = "closed" | "file_bytes" | "run_bytes" | "run_files";
type Sealing = {
  send: (command: string, args: string[]) => Promise<unknown>;
  seal: (value: unknown) => Promise<string>;
  unseal: (value: string) => Promise<unknown>;
};

const OWNERS = "code:generated-pieces:v1:owners";
const ownerKey = (owner: string) => `code:generated-pieces:v1:${owner}`;
/** Past the deadline of its run nothing can use a file. The sweep is faster; this only covers a Core that never returns. */
const EXPIRY_GRACE_MS = 60_000;

// One hash per attempt holds every file of it, so an attempt ends with one key. `<file>:state` is writing, finished,
// claimed or reading, and `<file>:<n>` is one sealed piece.
const SHARED = `
local key = KEYS[1]
local function drop(file)
  local pieces = tonumber(redis.call('HGET', key, file .. ':pieces') or '-1')
  if pieces < 0 then return 0 end
  if redis.call('HGET', key, file .. ':state') == 'writing' then redis.call('HINCRBY', key, 'writing', -1) end
  for piece = 0, pieces - 1 do redis.call('HDEL', key, file .. ':' .. piece) end
  redis.call('HDEL', key, file .. ':state', file .. ':pieces', file .. ':bytes')
  return 1
end
local function held(generation, credential)
  return redis.call('HGET', key, 'generation') == generation and redis.call('HGET', key, 'credential') == credential
end`;
// The budget itself knows the share of the attempt that writes now, so the share goes back exactly once, also when the
// record of that attempt is already gone. Files that arrived at once are not part of it.
const RELEASE = `
local budget = KEYS[2]
local function release(last)
  local attempt = tonumber(redis.call('HGET', budget, 'attempt') or '0')
  if attempt == 0 or attempt > last then return end
  redis.call('HINCRBY', budget, 'count', -tonumber(redis.call('HGET', budget, 'attempt_count')))
  redis.call('HINCRBY', budget, 'bytes', -tonumber(redis.call('HGET', budget, 'attempt_bytes')))
  redis.call('HDEL', budget, 'attempt', 'attempt_count', 'attempt_bytes')
end`;
// A newer attempt starts from nothing: what the older one wrote is gone and no longer counts.
const OPEN = `${SHARED}${RELEASE}
local generation, credential, file = ARGV[1], ARGV[2], ARGV[3]
local current = tonumber(redis.call('HGET', key, 'generation') or '0')
if current > tonumber(generation) or (current == tonumber(generation) and not held(generation, credential)) then return 'closed' end
if current < tonumber(generation) then redis.call('UNLINK', key) end
release(tonumber(generation) - 1)
if tonumber(redis.call('HGET', budget, 'count') or '0') >= tonumber(ARGV[4]) then return 'run_files' end
if tonumber(redis.call('HGET', budget, 'bytes') or '0') >= tonumber(ARGV[5]) then return 'run_bytes' end
redis.call('HINCRBY', budget, 'count', 1)
redis.call('HSET', budget, 'attempt', generation)
redis.call('HINCRBY', budget, 'attempt_count', 1)
redis.call('HINCRBY', budget, 'attempt_bytes', 0)
redis.call('EXPIRE', budget, ARGV[6])
redis.call('HSET', key, 'generation', generation, 'credential', credential, 'deadline', ARGV[7], 'locale', ARGV[9],
  file .. ':state', 'writing', file .. ':pieces', 0, file .. ':bytes', 0)
redis.call('HINCRBY', key, 'writing', 1)
redis.call('PEXPIREAT', key, ARGV[8])
redis.call('SADD', KEYS[3], ARGV[10])
return 'ok'`;
const APPEND = `${SHARED}
local file, size = ARGV[3], tonumber(ARGV[5])
if not held(ARGV[1], ARGV[2]) or redis.call('HGET', key, file .. ':state') ~= 'writing'
  or redis.call('HGET', key, file .. ':pieces') ~= ARGV[4] then return 'closed' end
if tonumber(redis.call('HGET', key, file .. ':bytes')) + size > tonumber(ARGV[7]) then drop(file); return 'file_bytes' end
if tonumber(redis.call('HGET', KEYS[2], 'bytes') or '0') + size > tonumber(ARGV[8]) then drop(file); return 'run_bytes' end
redis.call('HSET', key, file .. ':' .. ARGV[4], ARGV[6])
redis.call('HINCRBY', key, file .. ':pieces', 1)
redis.call('HINCRBY', key, file .. ':bytes', size)
redis.call('HINCRBY', KEYS[2], 'bytes', size)
if redis.call('HGET', KEYS[2], 'attempt') == ARGV[1] then redis.call('HINCRBY', KEYS[2], 'attempt_bytes', size) end
redis.call('EXPIRE', KEYS[2], ARGV[9])
return 'ok'`;
const FINISH = `${SHARED}
local file = ARGV[3]
if not held(ARGV[1], ARGV[2]) or redis.call('HGET', key, file .. ':state') ~= 'writing'
  or redis.call('HGET', key, file .. ':pieces') ~= ARGV[4] or redis.call('HGET', key, file .. ':bytes') ~= ARGV[5] then return 'closed' end
redis.call('HSET', key, file .. ':state', 'finished')
redis.call('HINCRBY', key, 'writing', -1)
return 'ok'`;
const ABORT = `${SHARED}
if held(ARGV[1], ARGV[2]) then return drop(ARGV[3]) end
return 0`;
// finished -> claimed -> reading. Each step happens once, so a ticket makes one reference and a reference one read.
const ADVANCE = `${SHARED}
local file = ARGV[1]
if redis.call('HGET', key, file .. ':state') ~= ARGV[2] or (ARGV[4] ~= '' and redis.call('HGET', key, 'generation') ~= ARGV[4]) then return false end
redis.call('HSET', key, file .. ':state', ARGV[3])
return {redis.call('HGET', key, file .. ':pieces'), redis.call('HGET', key, file .. ':bytes'), redis.call('HGET', key, 'deadline')}`;
const TAKE = `
local piece = redis.call('HGET', KEYS[1], ARGV[1])
if piece then redis.call('HDEL', KEYS[1], ARGV[1]) end
return piece`;
const DROP = `${SHARED}
return drop(ARGV[1])`;
const END = `${RELEASE}
release(tonumber(ARGV[1]))
local generation = redis.call('HGET', KEYS[1], 'generation')
if generation and tonumber(generation) > tonumber(ARGV[1]) then return 0 end
redis.call('UNLINK', KEYS[1])
redis.call('SREM', KEYS[3], ARGV[2])
return 1`;

const outcome = z.enum(["ok", "closed", "file_bytes", "run_bytes", "run_files"]);
const extent = z.tuple([z.coerce.number(), z.coerce.number(), z.coerce.number()]);
const sealedPiece = z.strictObject({ owner: z.uuid(), file: z.uuid(), piece: z.number(), bytes: z.string() });

/** Files that a script writes in pieces: sealed one by one, bound to one attempt, readable once and only when complete. */
export function createFilePieceStore(dependencies: Sealing) {
  const { send, seal, unseal } = dependencies;
  const run = (script: string, keys: string[], args: (string | number)[]) =>
    send("EVAL", [script, String(keys.length), ...keys, ...args.map(String)]);
  const drop = async (owner: string, file: string) => {
    await run(DROP, [ownerKey(owner)], [file]);
  };
  return {
    async open(lease: PieceLease, attempt: { deadlineAt: number; locale: string }): Promise<{ file: string } | { refused: PieceRefusal }> {
      const file = randomUUID();
      const reply = outcome.parse(
        await run(
          OPEN,
          [ownerKey(lease.owner), runBudgetKey(lease.owner), OWNERS],
          [
            lease.generation,
            lease.credentialDigest,
            file,
            CODE_FILE_LIMITS.files,
            CODE_FILE_LIMITS.totalBytes,
            CODE_FILE_LIMITS.ttlSeconds,
            attempt.deadlineAt,
            attempt.deadlineAt + EXPIRY_GRACE_MS,
            attempt.locale,
            lease.owner,
          ],
        ),
      );
      return reply === "ok" ? { file } : { refused: reply };
    },
    /** Pieces count when they are written, so files written at the same time share one limit. */
    async append(lease: PieceLease, file: string, piece: number, bytes: Uint8Array): Promise<PieceRefusal | null> {
      const content = await seal({ owner: lease.owner, file, piece, bytes: Buffer.from(bytes).toString("base64") });
      const reply = outcome.parse(
        await run(
          APPEND,
          [ownerKey(lease.owner), runBudgetKey(lease.owner)],
          [
            lease.generation,
            lease.credentialDigest,
            file,
            piece,
            bytes.byteLength,
            content,
            CODE_FILE_LIMITS.fileBytes,
            CODE_FILE_LIMITS.totalBytes,
            CODE_FILE_LIMITS.ttlSeconds,
          ],
        ),
      );
      return reply === "ok" ? null : reply;
    },
    async finish(lease: PieceLease, file: string, pieces: number, bytes: number): Promise<PieceRefusal | null> {
      const reply = outcome.parse(
        await run(FINISH, [ownerKey(lease.owner)], [lease.generation, lease.credentialDigest, file, pieces, bytes]),
      );
      return reply === "ok" ? null : reply;
    },
    async abort(lease: PieceLease, file: string) {
      await run(ABORT, [ownerKey(lease.owner)], [lease.generation, lease.credentialDigest, file]);
    },
    async locale(owner: string) {
      return z
        .string()
        .nullable()
        .parse(await send("HGET", [ownerKey(owner), "locale"]));
    },
    /** Turn a complete file into the one reference it may have. */
    async claim(owner: string, generation: number, file: string) {
      const reply = extent.nullable().parse(await run(ADVANCE, [ownerKey(owner)], [file, "finished", "claimed", generation]));
      return reply && { bytes: reply[1], deadlineAt: reply[2] };
    },
    /** One piece is in memory at a time, and it is gone from the store before it leaves Core. */
    async read(owner: string, file: string): Promise<{ bytes: number; body: ReadableStream<Uint8Array> } | null> {
      const reply = extent.nullable().parse(await run(ADVANCE, [ownerKey(owner)], [file, "claimed", "reading", ""]));
      if (!reply) return null;
      const [pieces, bytes] = reply;
      let next = 0;
      const body = new ReadableStream<Uint8Array>(
        {
          async pull(controller) {
            try {
              if (next === pieces) {
                await drop(owner, file);
                controller.close();
                return;
              }
              const content = await run(TAKE, [ownerKey(owner)], [`${file}:${next}`]);
              if (typeof content !== "string") throw new Error("code_file_unavailable");
              const piece = sealedPiece.parse(await unseal(content));
              if (piece.owner !== owner || piece.file !== file || piece.piece !== next) throw new Error("code_file_unavailable");
              next++;
              controller.enqueue(new Uint8Array(Buffer.from(piece.bytes, "base64")));
            } catch {
              await drop(owner, file).catch(() => undefined);
              // The reader learns that the file broke off, never what was in it.
              controller.error(new Error("code_file_unavailable"));
            }
          },
          cancel: () => drop(owner, file),
        },
        { highWaterMark: 0 },
      );
      return { bytes, body };
    },
    async writing(owner: string) {
      return Number((await send("HGET", [ownerKey(owner), "writing"])) ?? 0) > 0;
    },
    /** Every owner that may still hold pieces. */
    async owners() {
      return z.array(z.uuid()).parse(await send("SMEMBERS", [OWNERS]));
    },
    /** End an attempt: what it stored is gone and no longer counts. A newer attempt of the same run keeps its files. */
    async end(owner: string, generation: number) {
      await run(END, [ownerKey(owner), runBudgetKey(owner), OWNERS], [generation, owner]);
    },
  };
}
export type FilePieceStore = ReturnType<typeof createFilePieceStore>;
export const filePieces = createFilePieceStore({
  send: (command, args) => redis.send(command, args),
  seal: encryptSecret,
  unseal: decryptSecret,
});
