import { createHash, randomBytes } from "node:crypto";
import { sql } from "@k2b/cloud";
import { aiLive } from "@k2b/cloud/ai/live";
import { getCapabilityCatalogApp } from "@k2b/cloud/capabilities/server";
import { type CodeOutputWindow, CodeOutputWindowSchema, type CodeRunEntries, emptyCodeOutput } from "@k2b/cloud/code";
import {
  CAPABILITY_MAX_RESULT_BYTES,
  CodeAutomationTitleSchema,
  CodeCheckedVersionManifestSchema,
  cloudResourceRefAppId,
  type NormalizedCapabilityCall,
  NormalizedCapabilityCallSchema,
} from "@k2b/cloud/contracts";
import { authorizedId, buildAccessPrincipalCondition, createAccess, type PermissionLevel, type Principal } from "@k2b/cloud/server";
import { audit } from "@k2b/cloud/services";
import { isObjectEndedError } from "@k2b/cloud/services/resource-end";
import type { SQL, TransactionSQL } from "bun";
import type { z } from "zod";
import { type CodeContext, CodeDataError, CodeOwnerUnavailableError, codePermissionFromGrant, codePerson, readCodeOwner } from "./access";
import {
  CODE_INLINE_JSON_BYTES,
  CODE_RESULT_STORAGE_BYTES,
  type Code,
  type CodeCall,
  type CodeCallRefusalKind,
  type CodeOwner,
  CodeOwnerSchema,
  type CodeRefusedCall,
  type CodeRun,
  type CodeSourceFiles,
  CodeSourceFilesSchema,
  type CodeVersion,
  type CodeVersionManifest,
  CodeVersionManifestSchema,
  type codeQueryContracts,
} from "./contracts";
import { replayCodeOutput } from "./output";
import { type CodeOwnerRow, ownerOfRow } from "./owner-row";
import { deriveStoredCodePages, describeCodePages } from "./page-links";
import {
  type CodeResourceContext,
  codeEdit,
  codePresentation,
  codeView,
  requireCodeEdit,
  requireCodeView,
  withCodeWrite,
} from "./permissions";
import { type CodeEffectEvidence, CodeEffectEvidenceSchema } from "./read-model/effects";
import { createCodeServiceAccount } from "./service-account";
import { CODE_SETTINGS, codeSettings } from "./settings";
import { requireCodeSourcePermission } from "./source-access";
import { codeVersionMessages } from "./version-messages";

export { codeRowOwner } from "./owner-row";

/** C8/C13 pass their transaction for domain-row operations; admission settings use the registered settings API. */
export type CodeDb = SQL;
export type CodeRow = CodeOwnerRow & {
  id: string;
  title: string;
  service_account_id: string | null;
  service_account_handle?: string | null;
  state: Code["state"];
  active_version_id: string | null;
  pause_reason?: string | null;
  pause_rows?: string[];
  pause_policy_revision?: number | null;
  activated_at?: Date | null;
  activated_by?: string | null;
  activated_by_name?: string | null;
  paused_at?: Date | null;
  created_by: string | null;
  created_at: Date;
};
export const mapCode = (row: CodeRow, viewer?: { id: string; roles: readonly string[] }): Code => ({
  id: row.id,
  owner: CodeOwnerSchema.parse(ownerOfRow(row)),
  title: row.title,
  serviceAccountId: row.service_account_id,
  serviceAccountHandle: row.service_account_handle ?? null,
  state: row.state,
  activeVersionId: row.active_version_id,
  activatedAt: row.activated_at?.toISOString() ?? null,
  activatedBy:
    row.activated_by_name && viewer && (viewer.roles.includes("user") || viewer.id === row.activated_by)
      ? { name: row.activated_by_name }
      : null,
  pausedAt: row.state === "paused" ? (row.paused_at?.toISOString() ?? null) : null,
  pauseReason: row.pause_reason ?? null,
  pauseRows: row.pause_rows ?? [],
  pausePolicyRevision: row.pause_policy_revision ?? null,
  createdBy: row.created_by,
  createdAt: row.created_at.toISOString(),
});
/** Internal row lookup; public callers must use readCode, which authorizes before returning data. */
export const findCode = async (
  codeId: string,
  db: CodeDb = sql,
  viewer?: { id: string; roles: readonly string[] },
): Promise<Code | null> => {
  const [row] = await db<CodeRow[]>`SELECT c.*, sa.handle AS service_account_handle,
    COALESCE(NULLIF(trim(u.display_name),''),NULLIF(trim(concat_ws(' ',u.given_name,u.sn)),'')) AS activated_by_name FROM code.codes c
    LEFT JOIN auth.service_accounts sa ON sa.id=c.service_account_id
    LEFT JOIN auth.users u ON u.id=c.activated_by WHERE c.id = ${codeId}`;
  return row ? mapCode(row, viewer) : null;
};
/** Operation reviews need the authorized title without refreshing the detail view. */
export async function readEditableCode(id: string, context: CodeResourceContext) {
  const proof = await requireCodeEdit(id, context);
  const code = await findCode(authorizedId(proof, codeEdit, "write"));
  if (!code) throw new CodeDataError("NOT_FOUND", "Code not found.");
  return code;
}
export const readCode = async (id: string, context: CodeResourceContext) => {
  const proof = await requireCodeView(id, context);
  const codeId = authorizedId(proof, codeView, "read");
  const presentation = await codePresentation(proof, context);
  const viewer = codePerson(context);
  const [row] = await sql<(CodeRow & { needs_reconfirmation: boolean })[]>`SELECT c.*, sa.handle AS service_account_handle,
    COALESCE(NULLIF(trim(u.display_name),''),NULLIF(trim(concat_ws(' ',u.given_name,u.sn)),'')) AS activated_by_name,
    EXISTS (SELECT 1 FROM auth.mandates m WHERE m.owner_app_id IN ('core','runner') AND m.workload_type='code.version'
      AND m.workload_id=c.active_version_id::text AND m.policy IS NOT NULL AND m.state IN ('active','paused')) AS needs_reconfirmation
    FROM code.codes c LEFT JOIN auth.service_accounts sa ON sa.id=c.service_account_id
    LEFT JOIN auth.users u ON u.id=c.activated_by WHERE c.id=${codeId}`;
  if (!row) throw new CodeDataError("NOT_FOUND", "Code not found.");
  const code = mapCode(row, viewer);
  const permission = presentation.editor ? ("editor" as const) : ("reader" as const);
  // Detail reads refresh presentation separately; permission checks and previews stay read-only.
  if (presentation.title !== null && code.serviceAccountId) {
    await sql`UPDATE auth.service_accounts SET title=${presentation.title} WHERE id=${code.serviceAccountId}::uuid
          AND kind='code' AND title IS DISTINCT FROM ${presentation.title}`;
  }
  // A detail snapshot may name the person from this exact manual pause. Never put audit reads on admission or live events.
  let pausedBy: { name: string; isYou: boolean } | null = null;
  if (code.state === "paused" && code.pauseReason === "manual" && code.pausedAt) {
    const [pause] = await sql<{ name: string | null; is_you: boolean }[]>`SELECT e.actor_user_id=${viewer.id}::uuid AS is_you,
      COALESCE(NULLIF(trim(u.display_name),''),NULLIF(trim(concat_ws(' ',u.given_name,u.sn)),'')) AS name
      FROM code.codes c JOIN audit.events e ON e.target_type='code' AND e.target_id=c.id AND e.created_at=c.paused_at
      JOIN auth.users u ON u.id=e.actor_user_id
      WHERE c.id=${code.id} AND c.state='paused' AND c.pause_reason='manual'
        AND e.action='core.code.paused' AND e.outcome='allowed'
        AND e.created_at>=${code.pausedAt}::timestamptz AND e.created_at<${code.pausedAt}::timestamptz + interval '1 millisecond'
        AND (${viewer.roles.includes("user")} OR e.actor_user_id=${viewer.id}::uuid)
      ORDER BY e.id DESC LIMIT 1`;
    if (pause?.name) pausedBy = { name: pause.name, isYou: pause.is_you };
  }
  return { code: { ...code, pausedBy, needsReconfirmation: row.needs_reconfirmation }, permission };
};
/** Paginate a bounded candidate window. An empty authorized page may still have nextCursor. */
export const listCodes = async (
  input: { owner?: CodeOwner; ownerKind?: CodeOwner["kind"]; limit: number; cursor?: string },
  context: CodeContext,
) => {
  const user = codePerson(context);
  const isAdmin = user.roles.includes("admin");
  const ownOrShared = buildAccessPrincipalCondition({
    subject: context.authority.accessSubject,
    columns: {
      userId: sql`a.user_id`,
      groupId: sql`a.group_id`,
      serviceAccountId: sql`a.service_account_id`,
      authenticatedOnly: sql`a.authenticated_only`,
      basisId: sql`a.basis_id`,
      basisInherited: sql`a.basis_inherited`,
      // Code is shared with people and groups only.
      permission: null,
    },
  });
  const owner = input.owner;
  const kind = owner?.kind ?? input.ownerKind ?? null;
  const userId = owner?.kind === "person" ? owner.userId : null;
  const type = owner?.kind === "resource" ? owner.ref.type : null;
  const id = owner?.kind === "resource" ? owner.ref.id : null;
  const appId = owner?.kind === "app" ? owner.appId : null;
  const rows = await sql<(CodeRow & { permission: PermissionLevel })[]>`SELECT c.*, grants.permission, sa.handle AS service_account_handle,
    COALESCE(NULLIF(trim(u.display_name),''),NULLIF(trim(concat_ws(' ',u.given_name,u.sn)),'')) AS activated_by_name FROM code.codes c
    LEFT JOIN auth.service_accounts sa ON sa.id=c.service_account_id
    LEFT JOIN auth.users u ON u.id=c.activated_by
    LEFT JOIN LATERAL (
      SELECT COALESCE((array_agg(a.permission ORDER BY CASE a.permission WHEN 'admin' THEN 4 WHEN 'write' THEN 3 WHEN 'read' THEN 2 ELSE 1 END DESC))[1], 'none') AS permission
      FROM code.shares j JOIN auth.access a ON a.id=j.access_id WHERE j.code_id=c.id AND ${ownOrShared}
    ) grants ON true WHERE
    (${kind}::text IS NULL OR owner_kind = ${kind}) AND (${userId}::uuid IS NULL OR owner_user_id = ${userId}::uuid)
    AND (${type}::text IS NULL OR owner_type = ${type}) AND (${id}::text IS NULL OR owner_id = ${id})
    AND (${appId}::text IS NULL OR owner_app_id = ${appId})
    AND (${isAdmin} OR owner_user_id = ${user.id}::uuid
      OR EXISTS (SELECT 1 FROM code.shares j JOIN auth.access a ON a.id = j.access_id WHERE j.code_id = c.id AND (${ownOrShared}))
      OR ${owner?.kind === "resource" || owner?.kind === "app"})
    AND (${input.cursor ?? null}::text IS NULL OR c.id > ${input.cursor ?? null})
    ORDER BY c.id LIMIT ${input.limit + 1}`;
  const ownerAnswer =
    owner && owner.kind !== "person" && rows.slice(0, input.limit).some((row) => row.permission !== "write" && row.permission !== "admin")
      ? await readCodeOwner(owner, context).then(
          (value) => ({ value }),
          (error: unknown) => ({ error }),
        )
      : { value: null };
  const items = [];
  for (const row of rows.slice(0, input.limit)) {
    const code = mapCode(row, user);
    const permission = await codePermissionFromGrant(code, context, row.permission, input.owner ? "read" : "skip", async () => {
      if ("error" in ownerAnswer) throw ownerAnswer.error;
      return ownerAnswer.value;
    });
    if (permission) items.push({ code, permission });
  }
  return {
    items: items.map(({ code, permission }) => ({ ...code, permission })),
    nextCursor: rows.length > input.limit ? rows[input.limit - 1]!.id : null,
  };
};
/** Longest counted window: the person's day in any time zone, with room for a late start. */
const RUN_COUNT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
/** Runs of the caller's own personal Code since a recent moment. */
export const countOwnCodeRuns = async (input: { since: string }, context: CodeContext) => {
  const user = codePerson(context);
  const since = new Date(input.since);
  if (Number.isNaN(since.getTime()) || Date.now() - since.getTime() > RUN_COUNT_WINDOW_MS)
    throw new CodeDataError("BAD_INPUT", "Count runs of at most the last 7 days.");
  const [row] = await sql<{ runs: number; failed: number }[]>`SELECT count(*)::int AS runs,
      count(*) FILTER (WHERE r.state = 'failed')::int AS failed
    FROM code.codes c JOIN code.runs r ON r.code_id = c.id
    WHERE c.owner_kind = 'person' AND c.owner_user_id = ${user.id}::uuid AND r.created_at >= ${since}`;
  return { runs: row?.runs ?? 0, failed: row?.failed ?? 0 };
};
/**
 * Runs of one Code per local day for its run chart: one grouped statement over the `runs_code_history` index, at most 30
 * days, every day of the window present (also without a run). Failed counts cancelled runs too; queued, running and
 * skipped runs are no result yet and are not counted. Same read authority as `code.run.list`.
 */
export const countCodeRunDays = async (input: { codeId: string; days: number; timeZone: string }, context: CodeResourceContext) => {
  const { code } = await readCode(input.codeId, context);
  let today: string;
  try {
    // The caller's today in that zone, as YYYY-MM-DD; an unknown zone is the caller's mistake.
    today = new Intl.DateTimeFormat("en-CA", { timeZone: input.timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(
      new Date(),
    );
  } catch {
    throw new CodeDataError("BAD_INPUT", "Use an IANA time zone such as Europe/Berlin.");
  }
  const days = Math.min(30, Math.max(1, Math.trunc(input.days)));
  const rows = await sql<{ day: string; succeeded: number; failed: number }[]>`WITH window_days AS (
      SELECT ${today}::date - g AS day FROM generate_series(0, ${days - 1}::int) AS g
    )
    SELECT d.day::text AS day,
      count(r.id) FILTER (WHERE r.state = 'succeeded')::int AS succeeded,
      count(r.id) FILTER (WHERE r.state IN ('failed','cancelled'))::int AS failed
    FROM window_days d
    LEFT JOIN code.runs r ON r.code_id = ${code.id}
      AND r.created_at >= (d.day::timestamp AT TIME ZONE ${input.timeZone})
      AND r.created_at < ((d.day + 1)::timestamp AT TIME ZONE ${input.timeZone})
    GROUP BY d.day ORDER BY d.day`;
  return { days: rows.map((row) => ({ day: row.day, succeeded: row.succeeded, failed: row.failed })) };
};
const setting = async (key: keyof typeof CODE_SETTINGS, db?: CodeDb) => {
  const value = await codeSettings.get(key, db && db !== sql ? { cacheMissDb: db } : undefined);
  const definition = CODE_SETTINGS[key];
  if (!Number.isSafeInteger(value) || value < definition.min || value > definition.max) throw new Error(`Invalid Code setting: ${key}`);
  return value;
};
const jsonText = (value: unknown, forJsonbOrText = false): string => {
  try {
    const text = JSON.stringify(value, (key, item: unknown) => {
      const invalidText = (value: string) => /[\u0000]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value);
      if (forJsonbOrText && (invalidText(key) || (typeof item === "string" && invalidText(item))))
        throw new CodeDataError("BAD_INPUT", "Code storage requires valid Unicode without NUL characters.");
      return item;
    });
    if (text === undefined) throw new TypeError("Expected JSON");
    return text;
  } catch (error) {
    if (error instanceof CodeDataError) throw error;
    throw new CodeDataError("BAD_INPUT", "Code storage requires JSON data.");
  }
};
const jsonbBytes = async (text: string, db: CodeDb): Promise<number> => {
  const [row] = await db<{ bytes: number }[]>`SELECT octet_length(${text}::text::jsonb::text) AS bytes`;
  if (!row) throw new Error("JSON size query returned no row");
  return row.bytes;
};
/** Bounded UTF-16 chunks preserve pairs; a one-unit request may return one two-unit pair to make progress. */
export const codeTextChunk = (text: string, offset: number, length: number) => {
  if (offset > 0 && /[\uD800-\uDBFF]/.test(text[offset - 1] ?? "") && /[\uDC00-\uDFFF]/.test(text[offset] ?? ""))
    throw new CodeDataError("BAD_INPUT", "Offset splits a surrogate pair.");
  let end = Math.min(text.length, offset + length);
  if (end > offset && /[\uD800-\uDBFF]/.test(text[end - 1] ?? "") && /[\uDC00-\uDFFF]/.test(text[end] ?? "")) end--;
  if (end === offset && offset < text.length) end = Math.min(text.length, offset + 2);
  return { text: text.slice(offset, end), nextOffset: end < text.length ? end : null };
};
const bytes = (value: string) => Buffer.byteLength(value, "utf8");
const sha256 = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
/** C16 hashes { entry, files: sorted [path,content] pairs }; unsubmitted C6 snapshots omit entry. UTF-8/SHA-256. */
export const codeSourceHash = (source: CodeSourceFiles, entry?: string): string => {
  const files = Object.keys(source)
    .sort()
    .map((path) => [path, source[path]]);
  return sha256(JSON.stringify(entry === undefined ? files : { entry, files }));
};
export const codeBundleHash = (bundle: string): string => sha256(bundle);

/** Authoring is member-only, even when a guest owns Code or has an editor share. */
export const codeAuthor = (context: CodeContext) => {
  const user = codePerson(context, true);
  if (user.profile === "guest")
    throw new CodeDataError(
      "code_guests_cannot_author",
      codeVersionMessages.resolve(context.locale ? [context.locale] : []).t.guestsCannotAuthor,
    );
  return user;
};

/** Create one owner identity and its credentialless account in one transaction. This grants no target permissions. */
export const createCode = async (
  input: { owner: CodeOwner; title: string; chatConversationId?: string },
  context: CodeContext,
): Promise<Code> => {
  const user = codeAuthor(context);
  const owner = CodeOwnerSchema.parse(input.owner);
  let ownerTitle: string | null = null;
  if (owner.kind === "person") {
    if (owner.userId !== user.id) throw new CodeDataError("FORBIDDEN", "Personal Code must be created by its owner.");
  } else {
    if (owner.kind === "resource") {
      const appId = cloudResourceRefAppId(owner.ref);
      const catalog = await getCapabilityCatalogApp(appId, context.locale, context.authority);
      if (!catalog.ok) throw new CodeOwnerUnavailableError("Code owner provider unavailable");
      if (!catalog.data) throw new CodeDataError("NOT_FOUND", "Code owner not found.");
      if (!catalog.data.manifest.code?.owners.includes(owner.ref.type.slice(appId.length + 1)))
        throw new CodeDataError("BAD_INPUT", codeVersionMessages.resolve(context.locale ? [context.locale] : []).t.unsupportedOwner);
    }
    const presentation = await readCodeOwner(owner, context);
    if (!presentation) throw new CodeDataError("NOT_FOUND", "Code owner not found.");
    if (!presentation.admin) throw new CodeDataError("FORBIDDEN", "Owner administration required.");
    ownerTitle = presentation.title;
  }
  const title = input.title.trim();
  jsonText(title, true);
  if (!title || title.length > 200) throw new CodeDataError("BAD_INPUT", "Code title must contain 1–200 characters.");
  try {
    return await sql.begin(async (tx) => {
      const id = `c_${randomBytes(6).toString("hex")}`;
      let accountId: string | null = null;
      let accountHandle: string | null = null;
      if (owner.kind !== "person") {
        const account = await createCodeServiceAccount(tx, { codeId: id, owner, title: ownerTitle!, createdBy: user.id });
        accountId = account.id;
        accountHandle = account.handle;
      }
      // Only chat-tools supplies this trusted origin after resolving its conversation authority.
      // No FK: AI is optional and a chat disappearing during init remains a readable missing binding.
      const chatId = owner.kind === "person" ? (input.chatConversationId ?? null) : null;
      const [row] = await tx<
        CodeRow[]
      >`INSERT INTO code.codes(id,owner_kind,owner_user_id,owner_type,owner_id,owner_app_id,title,service_account_id,created_by,chat_conversation_id,chat_binding_revision)
        VALUES(${id},${owner.kind},${owner.kind === "person" ? owner.userId : null}::uuid,${owner.kind === "resource" ? owner.ref.type : null},${owner.kind === "resource" ? owner.ref.id : null},${owner.kind === "app" ? owner.appId : null},${title},${accountId}::uuid,${user.id}::uuid,${chatId}::uuid,${chatId ? 1 : 0}) RETURNING *`;
      if (!row) throw new Error("Code insert returned no row");
      if (chatId)
        await audit.record(
          {
            action: "core.code.chat_binding.changed",
            outcome: "allowed",
            actor: { userId: user.id },
            target: { type: "code", id },
            requestId: context.requestId,
            metadata: { before: null, after: chatId, revision: 1 },
          },
          tx,
        );
      return mapCode({ ...row, service_account_handle: accountHandle });
    });
  } catch (error) {
    // The application said yes before this transaction. The database asks again whether the object has ended.
    if (isObjectEndedError(error)) throw new CodeDataError("NOT_FOUND", "Code owner not found.");
    if (typeof error === "object" && error !== null && "code" in error && error.code === "23505")
      throw new CodeDataError("CONFLICT", "Owner already has Code.");
    throw error;
  }
};
/** Serialize local share/version edits. The caller supplies admission before taking the lock. */
export const lockCode = async (codeId: string, db: CodeDb): Promise<Code> => {
  const [row] = await db<CodeRow[]>`SELECT * FROM code.codes WHERE id = ${codeId} FOR UPDATE`;
  if (!row) throw new CodeDataError("NOT_FOUND", "Code not found.");
  return mapCode(row);
};

/** Common rights-editor backing: share only with persons/groups, never service accounts or wildcard principals. */
export const addCodeShare = async (
  id: string,
  principal: Extract<Principal, { type: "user" | "group" }>,
  permission: "editor" | "reader",
  context: CodeResourceContext,
): Promise<string> => {
  const result = await withCodeWrite(context, codeEdit, id, async (codeId, tx) => {
    if (!["user", "group"].includes(principal.type) || !["editor", "reader"].includes(permission))
      throw new CodeDataError("BAD_INPUT", "Invalid Code share.");
    await lockCode(codeId, tx);
    const userId = principal.type === "user" ? principal.userId : null;
    const groupId = principal.type === "group" ? principal.groupId : null;
    const [existing] = await tx<{ id: string }[]>`SELECT a.id FROM code.shares j JOIN auth.access a ON a.id=j.access_id
      WHERE j.code_id=${codeId} AND (a.user_id=${userId}::uuid OR a.group_id=${groupId}::uuid)`;
    if (existing) {
      await tx`UPDATE auth.access SET permission=${permission === "editor" ? "write" : "read"}::auth.permission_level WHERE id=${existing.id}::uuid`;
      await aiLive.publish(tx, { key: codeId, access: true });
      return existing.id;
    }
    const access = await createAccess({ principal, permission: permission === "editor" ? "write" : "read" }, tx);
    if (!access.ok) throw new CodeDataError("BAD_INPUT", access.error.message);
    await tx`INSERT INTO code.shares(code_id,access_id) VALUES(${codeId},${access.data.id}::uuid)`;
    return access.data.id;
  });
  aiLive.wake();
  return result;
};
export const removeCodeShare = async (id: string, accessId: string, context: CodeResourceContext): Promise<void> => {
  await withCodeWrite(context, codeEdit, id, async (codeId, tx) => {
    await lockCode(codeId, tx);
    await tx`DELETE FROM code.shares WHERE code_id = ${codeId} AND access_id = ${accessId}::uuid`;
  });
  aiLive.wake();
};

type VersionRow = {
  id: string;
  code_id: string;
  number: number;
  source_files: CodeSourceFiles;
  bundle: string;
  source_hash: string;
  bundle_hash: string;
  source_bytes: number;
  bundle_bytes: number;
  manifest: CodeVersionManifest | null;
  created_by: string | null;
  created_at: Date;
};
const mapVersion = (row: VersionRow): CodeVersion => ({
  id: row.id,
  codeId: row.code_id,
  number: row.number,
  files: Object.keys(row.source_files).sort(),
  sourceHash: row.source_hash,
  bundleHash: row.bundle_hash,
  sourceBytes: row.source_bytes,
  bundleBytes: row.bundle_bytes,
  manifestAvailable: row.manifest !== null,
  createdBy: row.created_by,
  createdAt: row.created_at.toISOString(),
});
/** Internal storage primitive for C8's transaction; CLI, chat and all push callers must use submitCodeVersion.
 * Save the full executable snapshot once; never fill the manifest by UPDATE.
 */
export const saveCodeVersion = async (
  codeId: string,
  input: {
    sourceFiles: CodeSourceFiles;
    bundle: string;
    manifest: CodeVersionManifest | null;
    baseVersionId: string | null;
    /** Original C16 check entry, bound into submitted source hashes. */
    entry?: string;
  },
  authorId: string,
  tx: TransactionSQL,
): Promise<CodeVersion> => {
  const source = CodeSourceFilesSchema.parse(input.sourceFiles);
  jsonText(source, true);
  jsonText(input.bundle, true);
  const manifest = input.manifest === null ? null : CodeVersionManifestSchema.parse(input.manifest);
  const sourceBytes = Object.entries(source).reduce((total, [path, content]) => total + bytes(path) + bytes(content), 0);
  const bundleBytes = bytes(input.bundle);
  const sourceLimit = await setting("core.code.source_bytes", tx);
  const fileLimit = await setting("core.code.source_files", tx);
  const bundleLimit = await setting("core.code.bundle_bytes", tx);
  const manifestLimit = await setting("core.code.manifest_bytes", tx);
  if (
    Object.keys(source).length < 1 ||
    Object.keys(source).length > fileLimit ||
    sourceBytes > sourceLimit ||
    bundleBytes > bundleLimit ||
    bytes(jsonText(manifest, true)) > manifestLimit
  )
    throw new CodeDataError("BAD_INPUT", "Code version exceeds storage limits.");
  await lockCode(codeId, tx);
  const [latest] = await tx<
    { id: string; number: number }[]
  >`SELECT id,number FROM code.versions WHERE code_id = ${codeId} ORDER BY number DESC LIMIT 1`;
  if ((latest?.id ?? null) !== input.baseVersionId) throw new CodeDataError("CONFLICT", "A newer Code version exists.");
  const [row] = await tx<
    VersionRow[]
  >`INSERT INTO code.versions(code_id,number,source_files,bundle,source_hash,bundle_hash,manifest,checked_pages,source_bytes,bundle_bytes,created_by)
      VALUES(${codeId},${(latest?.number ?? 0) + 1},${JSON.stringify(source)}::text::jsonb,${input.bundle},${codeSourceHash(source, input.entry)},${codeBundleHash(input.bundle)},${manifest === null ? null : JSON.stringify(manifest)}::text::jsonb,${JSON.stringify(deriveStoredCodePages(codeId, manifest))}::text::jsonb,${sourceBytes},${bundleBytes},${authorId}::uuid) RETURNING *`;
  if (!row) throw new Error("Version insert returned no row");
  return mapVersion(row);
};
export async function createCodeVersion(input: Parameters<typeof saveCodeVersion>[1] & { codeId: string }, context: CodeResourceContext) {
  const author = codeAuthor(context);
  const codeId = authorizedId(await requireCodeEdit(input.codeId, context), codeEdit, "write");
  return sql.begin((tx) => saveCodeVersion(codeId, input, author.id, tx));
}
/** UTF-16 offsets address the returned text; chunks never split a surrogate pair. */
export const readCodeVersion = async (
  input: {
    codeId: string;
    versionId: string;
    content?: { kind: "source"; path: string } | { kind: "bundle" | "manifest" };
    offset: number;
    length: number;
  },
  context: CodeResourceContext,
) => {
  const { codeId: requestedId, versionId, offset, length, content: requested } = input;
  const selection = requested && { ...requested };
  const id =
    selection?.kind === "source" || selection?.kind === "bundle"
      ? authorizedId(await requireCodeSourcePermission(requestedId, context), codeEdit, "read")
      : requestedId;
  const { code, permission } = await readCode(id, context);
  const [row] = await sql<VersionRow[]>`SELECT * FROM code.versions WHERE code_id = ${code.id} AND id = ${versionId}::uuid`;
  if (!row) throw new CodeDataError("NOT_FOUND", "Code version not found.");
  let text: string | undefined;
  if (selection?.kind === "bundle") text = row.bundle;
  if (selection?.kind === "manifest") text = row.manifest === null ? undefined : JSON.stringify(row.manifest);
  if (selection?.kind === "source") text = Object.hasOwn(row.source_files, selection.path) ? row.source_files[selection.path] : undefined;
  if (selection && text === undefined) throw new CodeDataError("NOT_FOUND", "Version content not found.");
  const content = text === undefined ? null : codeTextChunk(text, offset, length);
  const manifest = selection?.kind === "manifest" ? CodeCheckedVersionManifestSchema.safeParse(row.manifest) : null;
  const pages = manifest?.success
    ? describeCodePages(code.id, { id: row.id, manifest: manifest.data }, { codeId: code.id, person: codePerson(context), permission })
    : null;
  return { version: mapVersion(row), content, pages };
};

type RunRow = {
  id: string;
  code_id: string;
  version_id: string;
  trigger: CodeRun["trigger"];
  entrypoint: string;
  title: string | null;
  state: CodeRun["state"];
  outcome: string | null;
  first_refused_call_ordinal: number | null;
  input: unknown;
  output: unknown;
  created_at: Date;
  started_at: Date | null;
  ended_at: Date | null;
  rerun_of: string | null;
  rerun_by: string | null;
  rerun_by_name: string | null;
};
/** Like directory search: members see other people's names, guests only their own. */
const mapRun = (row: RunRow, viewer: { id: string; roles: readonly string[] }): CodeRun => {
  const title = CodeAutomationTitleSchema.safeParse(row.title);
  return {
    id: row.id,
    codeId: row.code_id,
    versionId: row.version_id,
    trigger: row.trigger,
    entrypoint: row.entrypoint,
    ...(title.success ? { title: title.data } : {}),
    state: row.state,
    outcome: row.outcome,
    firstRefusedCallOrdinal: row.first_refused_call_ordinal,
    createdAt: row.created_at.toISOString(),
    startedAt: row.started_at?.toISOString() ?? null,
    endedAt: row.ended_at?.toISOString() ?? null,
    rerunOf: row.rerun_of,
    rerunByName: row.rerun_by && (viewer.roles.includes("user") || row.rerun_by === viewer.id) ? row.rerun_by_name : null,
  };
};
/** Public run metadata deliberately has no input, output or calls. */
export const listCodeRuns = async (input: { codeId: string; cursor?: string; limit: number }, context: CodeResourceContext) => {
  await readCode(input.codeId, context);
  const [at, id] = input.cursor?.split("|") ?? [];
  const rows = await sql<
    (RunRow & { cursor_time: string })[]
  >`SELECT r.id,r.code_id,r.version_id,r.trigger,r.entrypoint,r.state,r.outcome,r.first_refused_call_ordinal,r.created_at,r.started_at,r.ended_at,r.rerun_of,r.rerun_by,
    (SELECT e->>'title' FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v.manifest->'entrypoints')='array' THEN v.manifest->'entrypoints' ELSE '[]'::jsonb END) e WHERE e->>'entrypoint'=r.entrypoint LIMIT 1) AS title,
    COALESCE(NULLIF(trim(u.display_name),''),NULLIF(trim(concat_ws(' ',u.given_name,u.sn)),''),u.uid) AS rerun_by_name,
    to_char(r.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_time
    FROM code.runs r LEFT JOIN code.versions v ON v.id=r.version_id LEFT JOIN auth.users u ON u.id = r.rerun_by WHERE r.code_id = ${input.codeId}
    AND (${at ?? null}::timestamptz IS NULL OR (r.created_at,r.id) < (${at ?? null}::timestamptz,${id ?? null}::uuid))
    ORDER BY r.created_at DESC,r.id DESC LIMIT ${input.limit + 1}`;
  const viewer = codePerson(context);
  return {
    items: rows.slice(0, input.limit).map((row) => mapRun(row, viewer)),
    nextCursor: rows.length > input.limit ? `${rows[input.limit - 1]!.cursor_time}|${rows[input.limit - 1]!.id}` : null,
  };
};
type CallRow = {
  ordinal: number;
  kind: CodeCall["kind"];
  call: NormalizedCapabilityCall;
  result: CodeCall["result"];
  state: CodeCall["state"];
  refusal_kind: CodeCallRefusalKind | null;
  started_at: Date;
  ended_at: Date | null;
};
const inlineCall = (row: CallRow) => {
  const callChunked = bytes(jsonText(row.call)) > CODE_INLINE_JSON_BYTES;
  const resultChunked = bytes(jsonText(row.result)) > CODE_INLINE_JSON_BYTES;
  return {
    ordinal: row.ordinal,
    kind: row.kind,
    capability: row.call.capability,
    refusalKind: row.refusal_kind,
    call: callChunked ? null : row.call,
    result: resultChunked ? null : row.result,
    callChunked,
    resultChunked,
    state: row.state,
    startedAt: row.started_at.toISOString(),
    endedAt: row.ended_at?.toISOString() ?? null,
  };
};
const runOutput = (run: { id: string; state: string; generation: number; console_output: CodeOutputWindow | null }) =>
  run.console_output
    ? Promise.resolve(CodeOutputWindowSchema.parse(run.console_output))
    : (run.state === "running" || run.state === "queued") && run.generation > 0
      ? replayCodeOutput(run.id)
      : Promise.resolve(emptyCodeOutput());

/** Same Code read authority as runRead and CLI; no call/input payload is loaded. */
export const readCodeRunEntries = async (
  input: { codeId: string; runId: string },
  context: CodeResourceContext,
): Promise<CodeRunEntries> => {
  const { permission } = await readCode(input.codeId, context);
  const [run] = await sql<
    {
      id: string;
      state: CodeRunEntries["state"];
      outcome: string | null;
      generation: number;
      console_output: CodeOutputWindow | null;
      started_at: Date | null;
      ended_at: Date | null;
    }[]
  >`SELECT id,state,outcome,generation,started_at,ended_at,
    CASE WHEN ${permission === "editor"} THEN console_output ELSE NULL END AS console_output
    FROM code.runs WHERE code_id=${input.codeId} AND id=${input.runId}::uuid`;
  if (!run) throw new CodeDataError("NOT_FOUND", "Code run not found.");
  return {
    state: run.state,
    outcome: run.outcome,
    startedAt: run.started_at?.toISOString() ?? null,
    endedAt: run.ended_at?.toISOString() ?? null,
    output: permission === "editor" ? await runOutput(run) : null,
  };
};

/** Readers receive contents:null. Editors page calls in invocation order, one by default. */
export const readCodeRun = async (input: z.input<typeof codeQueryContracts.runRead.input>, context: CodeResourceContext) => {
  const { permission } = await readCode(input.codeId, context);
  const [row] = await sql<
    RunRow[]
  >`SELECT r.id,r.code_id,r.version_id,r.trigger,r.entrypoint,r.state,r.outcome,r.first_refused_call_ordinal,r.created_at,r.started_at,r.ended_at,r.rerun_of,r.rerun_by,
    (SELECT e->>'title' FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v.manifest->'entrypoints')='array' THEN v.manifest->'entrypoints' ELSE '[]'::jsonb END) e WHERE e->>'entrypoint'=r.entrypoint LIMIT 1) AS title,
    COALESCE(NULLIF(trim(u.display_name),''),NULLIF(trim(concat_ws(' ',u.given_name,u.sn)),''),u.uid) AS rerun_by_name
    FROM code.runs r LEFT JOIN code.versions v ON v.id=r.version_id LEFT JOIN auth.users u ON u.id = r.rerun_by WHERE r.code_id = ${input.codeId} AND r.id = ${input.runId}::uuid`;
  if (!row) throw new CodeDataError("NOT_FOUND", "Code run not found.");
  const viewer = codePerson(context);
  if (permission === "reader") return { run: mapRun(row, viewer), contents: null };
  const [payload] = await sql<
    { input: CodeCall["result"]; output: CodeCall["result"]; console_output: CodeOutputWindow | null; generation: number }[]
  >`SELECT input,output,console_output,generation FROM code.runs WHERE id = ${input.runId}::uuid`;
  if (!payload) throw new CodeDataError("NOT_FOUND", "Code run not found.");
  // Fetch only the refused call's coordinates, never its potentially chunked/private input or result.
  const [firstRefusedCall] =
    row.first_refused_call_ordinal === null
      ? []
      : await sql<CodeRefusedCall[]>`
    SELECT ordinal,kind,call->>'capability' AS capability,call->'target' AS target FROM code.calls
    WHERE run_id=${input.runId}::uuid AND ordinal=${row.first_refused_call_ordinal} AND refusal_kind='target_refused'`;
  const limit = input.limit ?? 1;
  const rows = await sql<
    CallRow[]
  >`SELECT * FROM code.calls WHERE run_id = ${input.runId}::uuid AND ordinal > ${input.cursor ?? 0} ORDER BY ordinal LIMIT ${limit + 1}`;
  let selected: string | undefined;
  if (input.content?.kind === "input") selected = jsonText(payload.input);
  if (input.content?.kind === "output") selected = jsonText(payload.output);
  if (input.content?.kind === "call" || input.content?.kind === "result") {
    const [call] = await sql<CallRow[]>`SELECT * FROM code.calls WHERE run_id=${input.runId}::uuid AND ordinal=${input.content.ordinal}`;
    if (!call) throw new CodeDataError("NOT_FOUND", "Code call not found.");
    selected = jsonText(input.content.kind === "call" ? call.call : call.result);
  }
  const inputChunked = bytes(jsonText(payload.input)) > CODE_INLINE_JSON_BYTES;
  const outputChunked = bytes(jsonText(payload.output)) > CODE_INLINE_JSON_BYTES;
  const run = mapRun(row, viewer);
  const contents = {
    firstRefusedCall: firstRefusedCall ?? null,
    input: inputChunked ? null : payload.input,
    output: outputChunked ? null : payload.output,
    consoleOutput: (input.cursor ?? 0) === 0 ? await runOutput({ ...payload, id: input.runId, state: row.state }) : null,
    inputChunked,
    outputChunked,
    content: selected === undefined ? null : codeTextChunk(selected, input.offset ?? 0, input.length ?? 16_384),
  };
  // Allow for the provider and dispatcher envelopes, including a continuation even if all the rows might fit.
  const calls: ReturnType<typeof inlineCall>[] = [];
  let remaining =
    CAPABILITY_MAX_RESULT_BYTES -
    bytes(
      JSON.stringify({
        version: 1,
        data: { data: { run, contents: { ...contents, calls, nextCursor: Number.MAX_SAFE_INTEGER } } },
      }),
    );
  for (const row of rows.slice(0, limit)) {
    const call = inlineCall(row);
    remaining -= bytes(JSON.stringify(call)) + (calls.length ? 1 : 0);
    if (remaining < 0) {
      if (!calls.length) throw new Error("A Code call exceeds the response byte budget.");
      break;
    }
    calls.push(call);
  }
  return { run, contents: { ...contents, calls, nextCursor: rows.length > calls.length ? calls.at(-1)!.ordinal : null } };
};
/** Internal scheduler seam: pins version and admission budgets. C13 owns authorization, leasing and dispatch.
 * entrypoint is the declared handler name, including path handlers; never store concrete URLs, IDs or query strings.
 */
export const insertCodeRun = async (
  input: {
    codeId: string;
    versionId: string;
    trigger: CodeRun["trigger"];
    entrypoint: string;
    input: CodeCall["result"];
    /** The account of the event, beside the input: a Core of an earlier release reads the same input as before. */
    eventServiceAccountId?: string | null;
  },
  db: CodeDb = sql,
): Promise<string> => {
  const payloadBytes = await setting("core.code.payload_bytes", db);
  const callsLimit = await setting("core.code.calls_per_run", db);
  const encoded = jsonText(input.input, true);
  if ((await jsonbBytes(encoded, db)) > payloadBytes) throw new CodeDataError("BAD_INPUT", "Run input exceeds storage limit.");
  const [row] = await db<
    { id: string }[]
  >`INSERT INTO code.runs(code_id,version_id,trigger,entrypoint,input,payload_bytes,calls_limit,event_service_account_id) VALUES(${input.codeId},${input.versionId}::uuid,${input.trigger},${input.entrypoint},${encoded}::text::jsonb,${payloadBytes},${callsLimit},${input.eventServiceAccountId ?? null}::uuid) RETURNING id`;
  if (!row) throw new Error("Run insert returned no row");
  return row.id;
};
/** A count refusal is distinct from an input-byte refusal at the runner boundary. */
export class CodeCallLimitError extends CodeDataError {
  constructor() {
    super("BAD_INPUT", "Code call count exceeds storage limit before invocation.");
  }
}
/** A rolled-back issuance must never finish an ordinal subsequently reused by another call. */
export class CodeReceiptNotCommittedError extends CodeDataError {
  constructor() {
    super("CONFLICT", "Call receipt transaction did not commit.");
  }
}
type AppendCodeCallInput = {
  runId: string;
  kind: CodeCall["kind"];
  call: NormalizedCapabilityCall;
  callsLimit?: number;
  payloadLimit?: number;
  effectStarted?: boolean;
};
type CodeCallRunBudget = { id: string; payload_bytes: number; calls_limit: number };
/** Generic storage callers acquire the run lock before the next statement's snapshot. */
export const appendCodeCall = async (input: AppendCodeCallInput, db: TransactionSQL): Promise<number> => {
  const [run] = await db<CodeCallRunBudget[]>`SELECT id,payload_bytes,calls_limit FROM code.runs WHERE id=${input.runId}::uuid FOR UPDATE`;
  if (!run) throw new CodeDataError("NOT_FOUND", "Code run not found.");
  return (await appendLockedCodeCall(input, run, db)).ordinal;
};
/** Core bridge only: reuse the run budget projected by its fence in this transaction. */
export const appendLockedCodeCall = async (
  input: AppendCodeCallInput,
  run: CodeCallRunBudget,
  db: CodeDb,
): Promise<{ ordinal: number; receiptTransactionId: string }> => {
  if (input.runId !== run.id) throw new CodeDataError("BAD_INPUT", "Run budget does not match the call.");
  const call = NormalizedCapabilityCallSchema.parse(input.call);
  const encoded = jsonText(call, true);
  const [result] = await db<{ ordinal: number | null; calls_valid: boolean; payload_valid: boolean; transaction_id: string }[]>`
    WITH usage AS MATERIALIZED (
      SELECT COALESCE(MAX(ordinal),0)+1 AS ordinal,count(*) AS used FROM code.calls WHERE run_id=${run.id}::uuid
    ), budget AS MATERIALIZED (
      SELECT ${run.id}::uuid AS id,usage.ordinal,
        usage.used < LEAST(${run.calls_limit},${input.callsLimit ?? null}::int) AS calls_valid,
        octet_length(${encoded}::text::jsonb::text) <= LEAST(${run.payload_bytes},${input.payloadLimit ?? null}::int) AS payload_valid
      FROM usage
    ), inserted AS (
      INSERT INTO code.calls(run_id,ordinal,kind,call)
      SELECT id,ordinal,${input.kind},${encoded}::text::jsonb FROM budget
      WHERE calls_valid AND payload_valid AND ordinal <= ${run.calls_limit}
      RETURNING ordinal
    ), effect AS (
      UPDATE code.runs SET effect_started=TRUE WHERE id=${run.id}::uuid
        AND ${input.effectStarted ?? false} AND EXISTS (SELECT 1 FROM inserted)
    ) SELECT inserted.ordinal,budget.calls_valid,budget.payload_valid,pg_current_xact_id()::text AS transaction_id FROM budget LEFT JOIN inserted ON true`;
  if (!result) throw new CodeDataError("NOT_FOUND", "Code run not found.");
  if (!result.calls_valid) throw new CodeCallLimitError();
  if (!result.payload_valid) throw new CodeDataError("BAD_INPUT", "Capability call input exceeds storage limit before invocation.");
  if (result.ordinal === null) throw new CodeCallLimitError();
  return { ordinal: result.ordinal, receiptTransactionId: result.transaction_id };
};
/** Store the bounded result of one observation. No replay behavior is attached to this record. */
export const finishCodeCall = async (
  input: {
    runId: string;
    ordinal: number;
    state: "succeeded" | "failed";
    result: CodeCall["result"];
    refusalKind?: CodeCallRefusalKind | null;
    replayed?: boolean;
    confirmedEffect?: boolean;
    effect?: CodeEffectEvidence;
    endedAt: Date;
    receiptTransactionId?: string;
  },
  db: CodeDb,
): Promise<void> => {
  // Match settlement's run-before-call lock order, including late authoritative results.
  let encoded: string;
  let storable = true;
  try {
    encoded = jsonText(input.result);
  } catch (error) {
    if (!(error instanceof CodeDataError)) throw error;
    storable = false;
    encoded = jsonText({ code: "code_result_not_storable", message: error.message });
  }
  // Postgres json preserves exact text, including numeric exponents and escaped NUL.
  const size = bytes(encoded);
  const stored = size > CODE_RESULT_STORAGE_BYTES ? jsonText({ code: "code_result_exceeds_capability_contract", bytes: size }) : encoded;
  const confirmed =
    input.confirmedEffect === true &&
    input.state === "succeeded" &&
    !input.replayed &&
    storable &&
    size <= CODE_RESULT_STORAGE_BYTES &&
    input.result !== null &&
    typeof input.result === "object" &&
    !Array.isArray(input.result) &&
    input.result.ok === true;
  const evidence = CodeEffectEvidenceSchema.safeParse(input.effect);
  const effect = confirmed && evidence.success ? jsonText(evidence.data, true) : null;
  const refusalKind = input.state === "failed" ? (input.refusalKind ?? null) : null;
  const [result] = await db<{ count: number; receipt_committed: boolean }[]>`
    WITH run AS MATERIALIZED (SELECT id FROM code.runs WHERE id=${input.runId}::uuid FOR UPDATE),
    receipt AS MATERIALIZED (
      SELECT ${input.receiptTransactionId ?? null}::xid8 IS NULL
        OR pg_xact_status(${input.receiptTransactionId ?? null}::xid8)='committed' AS committed
    ), completed AS (
      UPDATE code.calls SET refusal_kind=${refusalKind},state=${input.state},result=${stored}::text::json,ended_at=${input.endedAt},
        replayed=${input.replayed ?? false},confirmed_effect=${confirmed} AND kind='action',
        effect=CASE WHEN ${confirmed} AND kind='action' THEN ${effect}::text::jsonb ELSE NULL END
      FROM run,receipt WHERE receipt.committed AND run_id=run.id AND ordinal=${input.ordinal} AND state IN ('running','uncertain')
      RETURNING run_id,ordinal
    ), refused AS (
      UPDATE code.runs SET first_refused_call_ordinal=CASE WHEN ${refusalKind}::text='target_refused'
          THEN LEAST(COALESCE(first_refused_call_ordinal,completed.ordinal),completed.ordinal) ELSE first_refused_call_ordinal END,
        effects_recorded=CASE WHEN ${confirmed} AND ended_at IS NOT NULL THEN FALSE ELSE effects_recorded END
      FROM completed WHERE code.runs.id=completed.run_id AND (${refusalKind}::text='target_refused' OR (${confirmed} AND ended_at IS NOT NULL))
    ) SELECT count(*)::int AS count,(SELECT committed FROM receipt) AS receipt_committed FROM completed`;
  if (result && !result.receipt_committed) throw new CodeReceiptNotCommittedError();
  if (result?.count !== 1) throw new CodeDataError("CONFLICT", "Call is missing or already finished.");
};
/** Retention is 30 days after termination; active/queued runs and immutable versions are never swept. */
export const expireCodeRuns = async (options: { now: Date; limit: number; db?: CodeDb }): Promise<number> => {
  if (!Number.isSafeInteger(options.limit) || options.limit < 1 || options.limit > 1000)
    throw new RangeError("Invalid Code retention batch size");
  const db = options.db ?? sql;
  const cutoff = new Date(options.now.getTime() - 30 * 86_400_000);
  const result =
    await db`DELETE FROM code.runs WHERE id IN (SELECT id FROM code.runs WHERE ended_at <= ${cutoff} ORDER BY ended_at,id LIMIT ${options.limit} FOR UPDATE SKIP LOCKED)`;
  // Match the existing thirty-day ledger retention. Keep open or live-turn
  // reservations, including long approval waits, until terminal settlement.
  await db`DELETE FROM code.chat_turn_budgets WHERE turn_id IN (
    SELECT b.turn_id FROM code.chat_turn_budgets b WHERE b.settled_at < ${cutoff} AND b.day < ${cutoff.toISOString()}::timestamptz::date
    ORDER BY b.settled_at,b.turn_id LIMIT ${options.limit} FOR UPDATE SKIP LOCKED)`;
  await db`DELETE FROM code.ai_daily_budget WHERE (day,scope_kind,scope_key) IN
    (SELECT day,scope_kind,scope_key FROM code.ai_daily_budget WHERE day < ${cutoff.toISOString()}::timestamptz::date
      ORDER BY day,scope_kind,scope_key LIMIT ${options.limit} FOR UPDATE SKIP LOCKED)`;
  return result.count;
};
