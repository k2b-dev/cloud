import { randomUUID } from "node:crypto";
import { redis, sql } from "@k2b/cloud";
import { CODE_FILE_LIMITS } from "@k2b/cloud/code";
import type { CapabilityExecutionContext, CapabilityStream } from "@k2b/cloud/contracts";
import { decryptSecret, encryptSecret } from "@k2b/cloud/services";
import { z } from "zod";
import { identityBudgetKey, runBudgetKey } from "./budget";
import { type FilePieceStore, filePieces } from "./pieces";

const snapshot = z.strictObject({
  purpose: z.literal("code-generated-file-v1"),
  key: z.uuid(),
  /** Set for a file that a script wrote in pieces: the attempt that holds them, with `key` as the file. */
  pieces: z.uuid().optional(),
  binding: z.string(),
  expiresAt: z.number(),
});
export const fileIdentity = (context: CapabilityExecutionContext) =>
  JSON.stringify([
    context.accessSubject.type === "user"
      ? ["user", context.accessSubject.userId]
      : ["service_account", context.accessSubject.serviceAccountId],
    context.actor.delegation?.mandateId ?? null,
    context.actor.delegation?.workloadId ?? null,
    context.actor.delegation?.workloadRun ?? null,
  ]);
const cacheKey = (key: string) => `code:generated-file:v1:${key}`;
const budgetKey = (context: CapabilityExecutionContext) => {
  const run = context.actor.delegation?.workloadRun;
  return run ? runBudgetKey(run) : identityBudgetKey(fileIdentity(context));
};
/** The running attempt that a file in pieces belongs to, if this call acts for it: its own run, or a chat job of this person. */
async function piecesGeneration(owner: string, context: CapabilityExecutionContext): Promise<number | null> {
  const run = context.actor.delegation?.workloadRun;
  if (run && run !== owner) return null;
  const subject = context.accessSubject;
  const [attempt] = run
    ? await sql<{ generation: number }[]>`SELECT generation FROM code.runs WHERE id=${owner}::uuid AND state='running'`
    : subject.type === "user"
      ? await sql<{ generation: number }[]>`SELECT generation FROM code.jobs
          WHERE id=${owner}::uuid AND kind='chat' AND state='running' AND owner_id=${subject.userId}::uuid`
      : [];
  return attempt?.generation ?? null;
}
// Reserve output memory before rendering, including concurrent calls. Failed work
// keeps its reservation; a success refunds the unused allowance, never its count.
export const RESERVE_FILE = `
local count = tonumber(redis.call('HGET', KEYS[1], 'count') or '0')
local bytes = tonumber(redis.call('HGET', KEYS[1], 'bytes') or '0')
if count >= tonumber(ARGV[1]) or bytes + tonumber(ARGV[2]) > tonumber(ARGV[3]) then return 0 end
redis.call('HINCRBY', KEYS[1], 'count', 1)
redis.call('HINCRBY', KEYS[1], 'bytes', ARGV[2])
redis.call('EXPIRE', KEYS[1], ARGV[4])
return 1`;
export const REFUND_FILE = `
if redis.call('EXISTS', KEYS[1]) == 0 then return 0 end
return redis.call('HINCRBY', KEYS[1], 'bytes', ARGV[1])`;
type GeneratedFileCacheDependencies = {
  send: (command: string, args: string[]) => Promise<unknown>;
  seal: (value: unknown) => Promise<string>;
  unseal: (value: string) => Promise<unknown>;
  pieces: Pick<FilePieceStore, "claim" | "read">;
  piecesGeneration: typeof piecesGeneration;
};
const cacheDependencies: GeneratedFileCacheDependencies = {
  send: (command, args) => redis.send(command, args),
  seal: encryptSecret,
  unseal: decryptSecret,
  pieces: filePieces,
  piecesGeneration,
};
const fileResponse = (body: BodyInit, mediaType: string, size: number) =>
  new Response(body, {
    headers: {
      "content-type": mediaType,
      "content-length": String(size),
      "content-disposition": "attachment",
      "x-content-type-options": "nosniff",
    },
  });
export function createGeneratedFileCache(dependencies: GeneratedFileCacheDependencies = cacheDependencies) {
  async function reserveGeneratedFile(context: CapabilityExecutionContext) {
    context.signal.throwIfAborted();
    const key = budgetKey(context);
    const granted = await dependencies.send("EVAL", [
      RESERVE_FILE,
      "1",
      key,
      String(CODE_FILE_LIMITS.files),
      String(CODE_FILE_LIMITS.fileBytes),
      String(CODE_FILE_LIMITS.totalBytes),
      String(CODE_FILE_LIMITS.ttlSeconds),
    ]);
    if (granted !== 1)
      throw Object.assign(new Error("File generation exceeds this run's file count or byte budget."), {
        code: "CODE_FILE_LIMIT",
        status: 429,
      });
    return key;
  }
  async function cacheGeneratedFile(
    bytes: Uint8Array,
    name: string,
    mediaType: string,
    context: CapabilityExecutionContext,
    reservation: string,
  ): Promise<CapabilityStream> {
    context.signal.throwIfAborted();
    if (bytes.byteLength > CODE_FILE_LIMITS.fileBytes)
      throw Object.assign(new Error("Generated file exceeds 50 MiB."), { code: "CODE_FILE_LIMIT", status: 400 });
    const key = randomUUID();
    const expiresAt = Date.now() + CODE_FILE_LIMITS.ttlSeconds * 1000;
    const binding = fileIdentity(context);
    const id = await dependencies.seal({ purpose: "code-generated-file-v1", key, binding, expiresAt });
    // Cache content is encrypted at rest and expires without a cleanup worker.
    const content = await dependencies.seal({ bytes: Buffer.from(bytes).toString("base64"), name, mediaType, size: bytes.byteLength });
    context.signal.throwIfAborted();
    await dependencies.send("SET", [cacheKey(key), content, "EX", String(CODE_FILE_LIMITS.ttlSeconds)]);
    await dependencies.send("EVAL", [REFUND_FILE, "1", reservation, String(bytes.byteLength - CODE_FILE_LIMITS.fileBytes)]);
    return { id, name, mediaType, size: bytes.byteLength, direction: "read", expiresAt: new Date(expiresAt).toISOString() };
  }
  /** The ticket of a finished file becomes its reference, once. Name and type come from the call, the size from the store. */
  async function claimPieces(
    ticket: string,
    name: string,
    mediaType: string,
    context: CapabilityExecutionContext,
  ): Promise<CapabilityStream> {
    context.signal.throwIfAborted();
    const [owner, key] = ticket.split(".");
    const parsed = z.tuple([z.uuid(), z.uuid()]).safeParse([owner, key]);
    const generation = parsed.success ? await dependencies.piecesGeneration(parsed.data[0], context) : null;
    const file = parsed.success && generation !== null ? await dependencies.pieces.claim(parsed.data[0], generation, parsed.data[1]) : null;
    if (!parsed.success || !file)
      throw Object.assign(new Error("This file is not available to this run. Create it again."), {
        code: "CODE_FILE_PIECES_CLOSED",
        status: 409,
      });
    const expiresAt = Math.min(Date.now() + CODE_FILE_LIMITS.ttlSeconds * 1000, file.deadlineAt);
    const id = await dependencies.seal({
      purpose: "code-generated-file-v1",
      key: parsed.data[1],
      pieces: parsed.data[0],
      binding: fileIdentity(context),
      expiresAt,
    });
    return { id, name, mediaType, size: file.bytes, direction: "read", expiresAt: new Date(expiresAt).toISOString() };
  }
  async function readGeneratedFile(stream: CapabilityStream, context: CapabilityExecutionContext): Promise<Response> {
    const grant = snapshot.parse(await dependencies.unseal(stream.id));
    if (grant.binding !== fileIdentity(context) || grant.expiresAt <= Date.now()) return new Response(null, { status: 403 });
    if (grant.pieces) {
      const file = await dependencies.pieces.read(grant.pieces, grant.key);
      if (!file) return new Response(null, { status: 410 });
      if (stream.size !== file.bytes) {
        await file.body.cancel();
        return new Response(null, { status: 409 });
      }
      return fileResponse(file.body, stream.mediaType, file.bytes);
    }
    const encoded = await dependencies.send("GETDEL", [cacheKey(grant.key)]);
    if (typeof encoded !== "string") return new Response(null, { status: 410 });
    const file = z
      .strictObject({ bytes: z.string(), name: z.string(), mediaType: z.string(), size: z.number() })
      .parse(await dependencies.unseal(encoded));
    const bytes = Buffer.from(file.bytes, "base64");
    if (file.size !== bytes.byteLength || stream.size !== file.size || stream.mediaType !== file.mediaType || stream.name !== file.name)
      return new Response(null, { status: 409 });
    context.signal.throwIfAborted();
    return fileResponse(bytes, file.mediaType, bytes.byteLength);
  }
  return { reserve: reserveGeneratedFile, put: cacheGeneratedFile, claim: claimPieces, read: readGeneratedFile };
}
const generatedFiles = createGeneratedFileCache();
export const reserveGeneratedFile = generatedFiles.reserve;
export const cacheGeneratedFile = generatedFiles.put;
export const claimPieces = generatedFiles.claim;
export const readGeneratedFile = generatedFiles.read;
