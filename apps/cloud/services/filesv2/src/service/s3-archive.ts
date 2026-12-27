import { sql, storage } from "@k2b/cloud";
import type { RequestActor } from "@k2b/cloud/server";
import { purposeSecretCipher, serviceAccounts } from "@k2b/cloud/services";
import { makeZip, predictLength } from "client-zip";
import { z } from "zod";
import { readBoundedBody } from "../bounded-body";
import { type ArchiveDownload, BATCH_LIMIT } from "../contracts";
import type { Binding } from "../data/bases";
import { FilesError } from "./errors";
import { ArchiveItems, currentCredential, storageBaseId } from "./machine-access";
import { joinPath, userPath } from "./paths";
import { checkedPath, S3_ROOT } from "./s3-root";

// Keep the Filegate ZIP budgets. The POST body carries the sealed selection, never a list of object keys.
export const S3_ARCHIVE_TICKET = "s3-archive";
const MANIFEST_BYTES = 128 * 1024;
const MAX_ENTRIES = 10_000;
const MAX_BYTES = 100 * 1024 ** 3;
const MAX_DEPTH = 64;
const CAPACITY = 4;
let active = 0;

const cipher = () => purposeSecretCipher("filesv2.s3-archive.v1");
export const ARCHIVE_LEASE_MS = 300_000;
const Claims = z.object({
  until: z.number(),
  userId: z.string(),
  delegated: z
    .object({
      id: z.string(),
      scopes: z.array(z.string()),
      credentialId: z.string().nullish(),
      credentialExpiresAt: z.string().nullish(),
      oauthClientId: z.string().nullish(),
    })
    .optional(),
  baseId: z.string(),
  bindingId: z.string(),
  basePath: z.string(),
  shareId: z.string().optional(),
  items: ArchiveItems,
});
type Claims = z.infer<typeof Claims>;
type Selection = Pick<Claims, "bindingId" | "basePath" | "shareId" | "items">;

// Portable ZIP paths, including on case-insensitive filesystems. Keep the original spelling in the archive.
function nameKey(name: string) {
  if (
    !userPath(name) ||
    Buffer.byteLength(name) > 4096 ||
    /[\p{Cc}:<>"|?*]/u.test(name) ||
    name.split("/").some((part) => /[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(part))
  )
    throw new FilesError("invalid_path");
  return name.normalize("NFC").toLowerCase().toUpperCase();
}

/** Check a selection and name its entries. The caller has authorized every path. */
export async function s3ArchiveItems(binding: Binding, paths: string[]): Promise<ArchiveItems> {
  if (binding.root !== S3_ROOT || binding.lifecycle !== "active") throw new FilesError("forbidden", 403);
  if (!paths.length || paths.length > BATCH_LIMIT) throw new FilesError("invalid_selection");
  const keys = paths.map((path) => `${nameKey(path)}/`).sort();
  if (keys.some((key, index) => index > 0 && key.startsWith(keys[index - 1]!))) throw new FilesError("path_conflict", 409);
  const targets = paths.map((path) => checkedPath(joinPath(binding.path, path), false));
  const rows = await sql<{ path: string; id: string }[]>`
    SELECT path, id FROM filesv2.s3_entries WHERE root = ${S3_ROOT} AND path = ANY(${sql.array(targets, "text")}::text[])`;
  const ids = new Map(rows.map((row) => [row.path, row.id]));
  return paths.map((path, index) => {
    const id = ids.get(targets[index]!);
    if (!id) throw new FilesError("not_found", 404);
    return { path, id };
  });
}

/** A ZIP for a person: local homes and groups grant read access to the whole bound tree, so its lease names no path. */
export async function s3ArchiveLease(
  origin: string,
  actor: RequestActor,
  binding: Binding,
  paths: string[],
  shareId?: string,
): Promise<ArchiveDownload> {
  const user = actor.kind === "user" ? actor.user : actor.delegatedUser;
  if (!user) throw new FilesError("forbidden", 403);
  const items = await s3ArchiveItems(binding, paths);
  const until = Date.now() + ARCHIVE_LEASE_MS;
  const claims: Claims = {
    until,
    userId: user.id,
    delegated:
      actor.kind === "service_account"
        ? {
            id: actor.serviceAccount.id,
            scopes: actor.scopes,
            credentialId: actor.credentialId,
            credentialExpiresAt: actor.credentialExpiresAt,
            oauthClientId: actor.oauthClientId,
          }
        : undefined,
    baseId: storageBaseId(binding),
    bindingId: binding.id,
    basePath: binding.path,
    shareId,
    items,
  };
  const json = JSON.stringify(claims);
  if (Buffer.byteLength(json) > MANIFEST_BYTES) throw new FilesError("archive_limited");
  return {
    url: `${origin}/share/filesv2/transfer/${S3_ARCHIVE_TICKET}`,
    method: "POST",
    manifest: cipher().encrypt(json, S3_ARCHIVE_TICKET),
    expires: new Date(until).toISOString(),
  };
}

async function openArchive(request: Request) {
  if (request.method !== "POST" || request.headers.get("content-type")?.split(";")[0] !== "application/x-www-form-urlencoded")
    throw new FilesError("forbidden", 403);
  let claims: Claims;
  try {
    // The cipher writes hex. Allow for the form field, version, nonce, tag and encoded separators.
    const bytes = await readBoundedBody(new Response(request.body, { headers: request.headers }), MANIFEST_BYTES * 2 + 128, request.signal);
    const values = new URLSearchParams(new TextDecoder().decode(bytes)).getAll("manifest");
    if (values.length !== 1) throw new FilesError("forbidden", 403);
    claims = Claims.parse(JSON.parse(cipher().decrypt(values[0]!, S3_ARCHIVE_TICKET)));
  } catch {
    request.signal.throwIfAborted();
    throw new FilesError("forbidden", 403);
  }
  if (claims.until <= Date.now()) throw new FilesError("transfer_expired", 410);
  return claims;
}

type Row = { path: string; selected: string; directory: boolean; modified: Date; size: number | string; object_key: string | null };

/** One snapshot of the selected entries and current revisions. No SQL transaction stays open while a client reads. */
async function archiveEntries(claims: Selection) {
  const selection = claims.items.map(({ id, path }) => ({ id, path: joinPath(claims.basePath, path) }));
  const rows = await sql<Row[]>`
    SELECT e.path, s.path AS selected, e.directory, e.modified, e.size, r.object_key
    FROM jsonb_to_recordset(${JSON.stringify(selection)}::text::jsonb) AS s(id uuid, path text)
    JOIN filesv2.bases b ON b.id = ${claims.bindingId} AND b.root = ${S3_ROOT} AND b.path = ${claims.basePath} AND b.lifecycle = 'active'
    JOIN filesv2.s3_entries top ON top.id = s.id AND top.root = b.root AND top.path = s.path
    CROSS JOIN LATERAL (
      -- The exact entry and the C-collated descendant range skip siblings such as Docs-other.
      SELECT top.path, top.directory, top.modified, top.size, top.revision_id
      UNION ALL
      (SELECT path, directory, modified, size, revision_id FROM filesv2.s3_entries
       WHERE top.directory AND root = ${S3_ROOT} AND path > top.path || '/' AND path < top.path || '0'
       ORDER BY path LIMIT ${MAX_ENTRIES + 1})
    ) e
    LEFT JOIN filesv2.s3_revisions r ON r.id = e.revision_id
    LIMIT ${MAX_ENTRIES + 1}`;
  if (rows.length > MAX_ENTRIES) throw new FilesError("archive_limited");
  const missing = new Set(selection.map((item) => item.path));
  const names = new Set<string>();
  let total = 0;
  const entries = rows.map((row) => {
    missing.delete(row.path);
    const name = row.path.slice(claims.basePath.length + 1);
    const key = nameKey(name);
    if (names.has(key)) throw new FilesError("path_conflict", 409);
    names.add(key);
    const size = Number(row.size);
    total += size;
    if (total > MAX_BYTES || row.path.slice(row.selected.length).split("/").length > MAX_DEPTH + 1) throw new FilesError("archive_limited");
    if (row.directory) return { name, lastModified: row.modified, mode: 0o700 };
    if (!row.object_key) throw new FilesError("unavailable", 503);
    return { name, lastModified: row.modified, mode: 0o600, size, key: row.object_key };
  });
  if (missing.size) throw new FilesError("not_found", 404);
  return entries;
}

function* sources(entries: Awaited<ReturnType<typeof archiveEntries>>, signal: AbortSignal) {
  for (const entry of entries) {
    signal.throwIfAborted();
    if (entry.key === undefined) {
      yield entry;
      continue;
    }
    const size = entry.size;
    let received = 0;
    const input = storage
      .file(entry.key)
      .stream({ signal, maxBytes: Math.max(1, size) })
      .pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            received += chunk.byteLength;
            controller.enqueue(chunk);
          },
          flush() {
            if (received !== size) throw new FilesError("unavailable", 503);
          },
        }),
        { signal },
      );
    yield { ...entry, input };
  }
}

/** At most one indexed read per second per public stream, plus a final check before completing the ZIP.
 * Revocation on any replica stops even a single large file. A stalled client pays nothing until it reads again. */
function archivePipe(shareId: string | undefined, length: bigint) {
  if (!shareId) return new TransformStream<Uint8Array, Uint8Array>();
  let nextCheck = Date.now() + 1000;
  let remaining = length;
  return new TransformStream<Uint8Array, Uint8Array>({
    async transform(chunk, controller) {
      remaining -= BigInt(chunk.byteLength);
      if (Date.now() >= nextCheck || remaining === 0n) {
        const [live] = await sql`SELECT 1 FROM filesv2.shares WHERE id = ${shareId} AND revoked_at IS NULL
          AND (expires_at IS NULL OR expires_at > now())`;
        if (!live) throw new FilesError("not_found", 404);
        nextCheck = Date.now() + 1000;
      }
      controller.enqueue(chunk);
    },
  });
}

export async function s3ArchiveTransfer(
  request: Request,
  userById: (id: string) => Promise<Extract<RequestActor, { kind: "user" }>["user"] | null>,
  authorize: (actor: RequestActor, claims: Claims) => Promise<void>,
) {
  const claims = await openArchive(request);
  return s3ArchiveResponse(claims, request.signal, async () => {
    const user = await userById(claims.userId);
    if (!user) throw new FilesError("forbidden", 403);
    let actor: RequestActor = { kind: "user", user };
    if (claims.delegated) {
      const { id, ...credential } = claims.delegated;
      const serviceAccount = await serviceAccounts.get({ id });
      if (serviceAccount?.kind !== "user_delegated") throw new FilesError("forbidden", 403);
      actor = { kind: "service_account", serviceAccount, delegatedUser: user, ...credential };
      await currentCredential(actor);
    }
    request.signal.throwIfAborted();
    await authorize(actor, claims);
  });
}

/** The ZIP of one selection. `authorize` runs inside the capacity bound and before any entry is read. */
export async function s3ArchiveResponse(selection: Selection, aborted: AbortSignal, authorize?: () => Promise<void>): Promise<Response> {
  if (active >= CAPACITY) throw new FilesError("unavailable", 503);
  active++;
  try {
    await authorize?.();
    aborted.throwIfAborted();
    const entries = await archiveEntries(selection);
    aborted.throwIfAborted();
    const stop = new AbortController();
    const signal = AbortSignal.any([aborted, stop.signal]);
    const length = predictLength(entries);
    const pipe = archivePipe(selection.shareId, length);
    const response = new Response(pipe.readable, {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": 'attachment; filename="files.zip"',
        "Content-Length": String(length),
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
      },
    });
    // pipeTo propagates failures to the response. A downstream cancel must also stop the current S3 reader.
    const release = () => {
      stop.abort();
      active--;
    };
    void makeZip(sources(entries, signal)).pipeTo(pipe.writable, { signal }).then(release, release);
    return response;
  } catch (error) {
    active--;
    throw error;
  }
}
