import { getApp, sql } from "@k2b/cloud";
import { runAiStructured } from "@k2b/cloud/ai";
import { getCapabilityCatalogApp } from "@k2b/cloud/capabilities/server";
import type { CodeVersionReadModel } from "@k2b/cloud/contracts";
import { resolveHistoryActors } from "@k2b/cloud/server";
import { audit, canRepairAppAccess, coreSettings } from "@k2b/cloud/services";
import { listPending, presentPendingApproval } from "@k2b/cloud/services/approvals";
import { historyActorLabel } from "@k2b/cloud/shared";
import { type CodeAdminCounts, readCodeAdminCounts } from "@k2b/cloud/ssr/code-admin-counts";
import type { CodePageRefusal } from "@k2b/cloud/ssr/code-page/data";
import { catalogCache, presentRefusedCall } from "@k2b/cloud/ssr/code-page/load";
import { diffArrays } from "diff";
import { z } from "zod";
import { type CodeContext, CodeDataError, CodeOwnerUnavailableError, readCodeOwner } from "./access";
import { type AdminApprovalSchema, type AdminCodeSchema, type AdminDecidedSchema, ApprovalCursorSchema } from "./admin-list-contracts";
import { type CodeAutomationView, describeCodeAutomations } from "./automation-view";
import type { Code, CodeOwner, CodeRun, CodeSourceFiles } from "./contracts";
import { CodeIdSchema } from "./contracts";
import { type CodeDatabaseUsage, readCodeDatabaseUsage } from "./database";
import { listCodeCleanupJobs } from "./lifecycle";
import type { CodeCleanupJob } from "./lifecycle-contracts";
import { codeAdminPermissionChanges } from "./permission-changes";
import { type CodeResourceContext, codeActivation, createCodeResourceContext, requireCodeView } from "./permissions";
import { readCodePolicyGroups, readCodePolicyGroupsOf, readCodePolicySnapshot, requireCodePolicyAdmin } from "./policy";
import {
  CODE_POLICY_ROWS,
  type CodePolicy,
  CodePolicyPresetSchema,
  type CodePolicyRow,
  CodePolicyRowSchema,
  type CodePolicyValue,
  CodePolicyValueSchema,
} from "./policy-contracts";
import { type CodePolicyGroups, effective } from "./policy-effective";
import { storeCodeVersionExplanation } from "./read-model/explanation";
import { codeReadModelMessages } from "./read-model/messages";
import { readModelNames } from "./read-model/names";
import { canReadVersionText, presentCodeVersion, restrictVersionEvidence } from "./read-model/present";
import { readCodeReviewComments } from "./review-comments";
import type { CodeReviewComment, CodeSubmissionOrigin } from "./review-contracts";
import { readCodeRunnerMetrics } from "./scheduling";
import type { CodeRunnerMetrics } from "./scheduling-contracts";
import { codeSettings } from "./settings";
import { listCodeRuns, readCodeRun } from "./store";
import {
  type CodeCheckedVersionManifest,
  CodeCheckedVersionManifestSchema,
  type CodeVersionBinding,
  type CodeVersionDecision,
  type CodeVersionDiffFile,
} from "./version-contracts";
import { codeVersionDiff } from "./version-diff";
import { type CodeVersionEvidence, CodeVersionEvidenceSchema } from "./version-evidence";
import { codeVersionMessages } from "./version-messages";
import { listCodeVersions } from "./versions";

/**
 * Cloud-admin read model for Administration › Code. Every reader requires the Code policy admin gate first;
 * mutations stay with the C8/C7 services (`decideCodeVersion`, `previewCodePolicy`, `updateCodePolicy`).
 */

/** Line totals for a changed version; `lines` counts the whole first version. Null totals mean the summary budget ran out. */
export type CodeAdminDiffStat = CodeAdminApproval["stat"];
export type CodeAdminApproval = z.infer<typeof AdminApprovalSchema>;
export type CodeAdminDecided = z.infer<typeof AdminDecidedSchema>;
export type CodeAdminPermissionChange = {
  operation: string;
  target: { type: string; id: string | null } | null;
  file: string;
  line: number;
  change: "added" | "same" | "removed";
};
export type CodeAdminWhyRow = { row: CodePolicyRow; source: "default" | "group" | "veto"; groups: string[] };
export type CodeAdminApprovalDetail = {
  summary?: string | null;
  approvalId: string | null;
  status: import("./version-contracts").CodeVersionSubmission["status"];
  code: Pick<Code, "id" | "title" | "owner" | "state">;
  /** The person, or the place as its type's reader names it for this admin; null when it cannot be read. */
  ownerName: string | null;
  origin?: CodeSubmissionOrigin;
  comments?: { items: CodeReviewComment[]; nextBefore: string | null; total: number };
  previousChangesRequest?: {
    versionId: string;
    number: number;
    message: string;
    comments: CodeReviewComment[];
    nextBefore: string | null;
  } | null;
  access?: { title: string; area: string; kind?: "query" | "action"; policyRow?: CodePolicyRow; file: string; line: number }[];
  canUpdate?: boolean;
  activationState?: import("./activation-contracts").CodeActivationState | null;
  pages?: { file: string; line: number; method: string; path: string; public: boolean; ownerData: boolean; scripts: boolean }[];
  activeVersion?: { id: string; number: number } | null;
  version: { id: string; number: number; submittedAt: string; author: { id: string | null; name: string | null } };
  binding: CodeVersionBinding;
  comparison: { versionId: string; number: number; decidedAt: string | null; decidedBy: string | null } | null;
  /** Full rows for CodeDiff; null when the diff could not be read. */
  files: CodeVersionDiffFile[] | null;
  /** The baseline moved after submission; deciding would fail with code_comparison_stale. */
  staleComparison: boolean;
  permissions: CodeAdminPermissionChange[];
  why: CodeAdminWhyRow[];
  ai: boolean;
  database?: boolean;
  /** Automations named as the Code page names them; identifiers remain the keys. */
  automations?: CodeAutomationView[];
  newer: { versionId: string; number: number; author: string | null; submittedAt: string } | null;
  /** Only the advisory C5 eligibility; the decision rechecks it under locks. */
  canApprove: boolean;
  own: boolean;
  soleAdminNotice: string | null;
  decision: (CodeVersionDecision & { decidedByName: string | null }) | null;
  /** Full immutable version origin list, with or without secret bindings. */
  internet: string[];
  /** Selected immutable bindings, independently reviewed from internet destinations. */
  secrets: NonNullable<CodeCheckedVersionManifest["secrets"]>;
  /** What Core recorded at submission, for this version and the one it compares with; null on versions without a record. */
  evidence: CodeVersionEvidence | null;
  comparisonEvidence: CodeVersionEvidence | null;
  /** The stored explanation in the request locale; null until a reviewer asks for one. */
  explanation: string | null;
  /** Localized catalog titles for operations and target types; ids stay the fallback. */
  titles: { operations: Record<string, string>; types: Record<string, string> };
  /** The version in words, as every Code surface shows it; null when its manifest cannot be read. */
  readModel?: CodeVersionReadModel | null;
  /** The submitter's avatar, for the review head. */
  authorAvatarHash?: string | null;
};
export type CodeAdminCodeStatus = CodeAdminCode["status"];
export type CodeAdminCode = z.infer<typeof AdminCodeSchema>;
export type CodeAdminCodeFilter = { reported?: boolean; status?: CodeAdminCodeStatus; app?: string; q?: string };
export type CodeAdminCodeDetail = {
  code: CodeAdminCode & { createdAt: string; serviceAccountHandle: string | null };
  versions: Array<Awaited<ReturnType<typeof listCodeVersions>>["items"][number] & { authorName: string | null }>;
  /** Recent runs, each with its automation as its own version declares it, when that version can be read. */
  runs: Array<CodeRun & { automation?: CodeAutomationView }>;
  cleanup: CodeCleanupJob[];
  pendingVersionId: string | null;
  database?: CodeDatabaseUsage;
  /**
   * Code of an app has its Code page here: the newest finished run's target refusal, as any Code page shows it. The
   * target comes only for editors of that Code, by type and ID from the registry; null for other Code.
   */
  refusal: { refusal: CodePageRefusal; editor: boolean } | null;
};
export type CodeAdminSummary = CodeAdminCounts & { paused: number; decisions: number; codes: number; groups: number; cleanup: number };
export type CodeAdminPolicy = {
  policy: CodePolicy;
  updatedByName: string | null;
  /** Code with an active or paused version that uses a classification. */
  usage: Partial<Record<CodePolicyRow, number>>;
  groups: { id: string; name: string; rules: number; members: number; parents: string[] }[];
};
export type CodeAdminEffective = {
  person: { id: string; name: string };
  groups: { id: string; name: string; parents: string[] }[];
  rows: { row: CodePolicyRow; value: CodePolicyValue; source: "default" | "group" | "veto"; groups: string[] }[];
};

const PAGE = 20;
/** Opaque approval page cursor: request time with microseconds and request UUID. */
/** Shared budget for list summaries; exhaustion shows file counts instead of line totals. */
const SUMMARY_BUDGET_MS = 150;

const iso = (value: Date | string) => new Date(value).toISOString();
const lines = (text: string) => (text === "" ? [] : text.split("\n"));

/** Line totals for list rows under one shared time budget, never blocking the page on a pathological diff. */
export function codeAdminDiffStat(before: CodeSourceFiles | null, after: CodeSourceFiles, deadline: number): CodeAdminDiffStat {
  const paths = [...new Set([...Object.keys(before ?? {}), ...Object.keys(after)])];
  const changed = paths.filter((path) => before?.[path] !== after[path]);
  const total = Object.values(after).reduce((sum, text) => sum + lines(text).length, 0);
  if (!before) return { first: true, added: total, removed: 0, lines: total, files: changed.length };
  let added = 0;
  let removed = 0;
  for (const path of changed) {
    const remaining = deadline - performance.now();
    const parts = remaining > 0 ? diffArrays(lines(before[path] ?? ""), lines(after[path] ?? ""), { timeout: remaining }) : undefined;
    if (!parts) return { first: false, added: null, removed: null, lines: total, files: changed.length };
    for (const part of parts) {
      if (part.added) added += part.value.length;
      else if (part.removed) removed += part.value.length;
    }
  }
  return { first: false, added, removed, lines: total, files: changed.length };
}

const parseManifest = (value: unknown): CodeCheckedVersionManifest | null => {
  const parsed = CodeCheckedVersionManifestSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
};

const parseEvidence = (value: unknown): CodeVersionEvidence | null => {
  const parsed = CodeVersionEvidenceSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
};

const roleContext = (context: CodeContext) => ({ kind: "request" as const, authority: context.authority });

/** Whose groups decide a version's rows: a personal owner's, otherwise the author's. */
const policySubject = (owner: CodeOwner, authorId: string | null) => (owner.kind === "person" ? owner.userId : authorId);

/** The rows of a version that need a Cloud admin under the policy, with the groups of the deciding rule by ID. */
const adminRows = (owner: CodeOwner, rows: readonly CodePolicyRow[], policy: CodePolicy, groups: CodePolicyGroups) =>
  rows.flatMap((row) => {
    const result = effective(row, owner, policy.definition, groups);
    return result.value === "admin" ? [{ row, source: result.source, groupIds: result.groupIds }] : [];
  });

/** The rows of a version that need a Cloud admin under the current policy, with the rule that decided. */
async function whyRows(owner: CodeOwner, authorId: string | null, rows: readonly CodePolicyRow[]): Promise<CodeAdminWhyRow[]> {
  const policy = await readCodePolicySnapshot();
  const groups = await readCodePolicyGroups(policySubject(owner, authorId));
  const names = await groupNames(groups.groups.map((group) => group.id));
  return adminRows(owner, rows, policy, groups).map(({ groupIds, ...row }) => ({
    ...row,
    groups: groupIds.map((id) => names.get(id) ?? id),
  }));
}

/**
 * The owner's name for a list row without a statement per row: a person's name from the list's own query, an app's
 * name from the registry (what its owner reader answers), a place's title from its app's reader once per place.
 */
const listOwnerName = (context: CodeContext) => {
  const places = new Map<string, Promise<string | null>>();
  return async (owner: CodeOwner, personName: string | null): Promise<string | null> => {
    if (owner.kind === "person") return personName;
    if (owner.kind === "app") return (await getApp(owner.appId))?.name ?? null;
    const key = `${owner.ref.type}\u0000${owner.ref.id}`;
    const name = places.get(key) ?? reviewOwnerName(owner, context);
    places.set(key, name);
    return name;
  };
};

async function groupNames(ids: readonly string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const rows = await sql<{ id: string; name: string }[]>`SELECT id,name FROM auth.groups WHERE id=ANY(${sql.array([...ids], "uuid")})`;
  return new Map(rows.map((row) => [row.id, row.name]));
}

async function userName(id: string | null): Promise<string | null> {
  if (!id) return null;
  const [row] = await sql<{ name: string }[]>`SELECT COALESCE(NULLIF(display_name,''),uid) AS name FROM auth.users WHERE id=${id}::uuid`;
  return row?.name ?? null;
}

async function userNames(ids: readonly string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids)].filter((id) => /^[0-9a-f-]{36}$/i.test(id));
  if (!unique.length) return new Map();
  const rows = await sql<{ id: string; name: string }[]>`SELECT id,COALESCE(NULLIF(display_name,''),uid) AS name
    FROM auth.users WHERE id=ANY(${sql.array(unique, "uuid")})`;
  return new Map(rows.map((row) => [row.id, row.name]));
}

/** Counts for the area column. */
export async function readCodeAdminSummary(context: CodeContext, preloadedCounts?: CodeAdminCounts): Promise<CodeAdminSummary> {
  const person = requireCodePolicyAdmin(context);
  const counts = preloadedCounts ?? (await readCodeAdminCounts({ approverUserId: person.id, roleContext: roleContext(context) }));
  const [row] = await sql<Omit<CodeAdminSummary, keyof CodeAdminCounts>[]>`SELECT
    (SELECT count(*)::int FROM code.codes) AS codes,
    (SELECT count(*)::int FROM code.codes WHERE state='paused') AS paused,
    (SELECT count(*)::int FROM code.version_decisions) AS decisions,
    (SELECT count(DISTINCT group_id)::int FROM code.policy_rules WHERE group_id IS NOT NULL) AS groups,
    ((SELECT count(*)::int FROM code.cleanup_jobs)+(SELECT count(*)::int FROM code.database_deletions)) AS cleanup`;
  return { ...(row ?? { paused: 0, decisions: 0, codes: 0, groups: 0, cleanup: 0 }), ...counts };
}

/** Open version requests, newest first, bounded to one page. */
export async function listCodeAdminApprovals(
  context: CodeContext,
  page: { cursor?: string; q?: string } = {},
): Promise<{ items: CodeAdminApproval[]; nextCursor: string | null }> {
  requireCodePolicyAdmin(context);
  const [at, id] = page.cursor?.split("|") ?? [];
  const after = at && id && ApprovalCursorSchema.safeParse(page.cursor).success ? { at, id } : null;
  const rows = await sql<
    {
      approval_id: string;
      code_id: string;
      version_id: string;
      number: number;
      title: string;
      owner_kind: CodeOwner["kind"];
      owner_user_id: string | null;
      owner_type: string | null;
      owner_id: string | null;
      owner_app_id: string | null;
      author_id: string | null;
      author_name: string | null;
      author_avatar: string | null;
      owner_name: string | null;
      created_at: Date;
      cursor_time: string;
      source_files: CodeSourceFiles;
      manifest: unknown;
      active_number: number | null;
      comparison_files: CodeSourceFiles | null;
    }[]
  >`SELECT to_char(r.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_time,s.approval_id,s.code_id,s.version_id,v.number,c.title,c.owner_kind,c.owner_user_id,c.owner_type,c.owner_id,c.owner_app_id,
      v.created_by AS author_id,COALESCE(NULLIF(u.display_name,''),u.uid) AS author_name,u.avatar_hash AS author_avatar,r.created_at,v.source_files,v.manifest,
      COALESCE(NULLIF(o.display_name,''),o.uid) AS owner_name,cmp.source_files AS comparison_files, active.number AS active_number
    FROM code.version_submissions s JOIN approvals.requests r ON r.id=s.approval_id
      JOIN code.versions v ON v.id=s.version_id JOIN code.codes c ON c.id=s.code_id
      LEFT JOIN auth.users u ON u.id=v.created_by LEFT JOIN auth.users o ON o.id=c.owner_user_id
      LEFT JOIN code.versions active ON active.id=c.active_version_id
      LEFT JOIN code.versions cmp ON cmp.id=(s.binding->>'comparisonVersionId')::uuid
    WHERE r.status='pending' AND r.expires_at>now()
      AND (${page.q ?? null}::text IS NULL OR strpos(lower(concat_ws(' ',c.title,c.owner_type,c.owner_app_id,coalesce(nullif(u.display_name,''),u.uid),coalesce(nullif(o.display_name,''),o.uid),'Version '||v.number)),lower(${page.q ?? null}::text))>0)
      AND (${after?.at ?? null}::timestamptz IS NULL OR (r.created_at,r.id) < (${after?.at ?? null}::timestamptz,${after?.id ?? null}::uuid))
    ORDER BY r.created_at DESC,r.id DESC LIMIT ${PAGE + 1}`;
  const deadline = performance.now() + SUMMARY_BUDGET_MS;
  const shown = rows.slice(0, PAGE).map((row) => ({ row, owner: ownerOf(row), manifest: parseManifest(row.manifest) }));
  // One policy read and one membership read for the whole page, never one per row.
  const judged = shown.filter((entry) => entry.manifest);
  const policy = judged.length ? await readCodePolicySnapshot() : null;
  const memberships = await readCodePolicyGroupsOf(judged.flatMap(({ owner, row }) => policySubject(owner, row.author_id) ?? []));
  const ownerName = listOwnerName(context);
  const texts = codeVersionMessages.resolve(context.locale ? [context.locale] : []).t;
  const none: CodePolicyGroups = { groups: [], ancestors: [] };
  const items: CodeAdminApproval[] = [];
  for (const { row, owner, manifest } of shown) {
    const subject = policySubject(owner, row.author_id);
    const why = manifest && policy ? adminRows(owner, manifest.policyRows, policy, (subject && memberships.get(subject)) || none) : [];
    const strictest = [...why].sort((a, b) => CODE_POLICY_ROWS.indexOf(b.row) - CODE_POLICY_ROWS.indexOf(a.row))[0];
    items.push({
      owner,
      ownerName: await ownerName(owner, row.owner_name),
      activeNumber: row.active_number,
      mainChange: strictest ? texts.reviewReason({ row: strictest.row }) : texts.reviewRequired,
      reason: strictest ? { row: strictest.row, label: texts.reviewRequired } : null,
      approvalId: row.approval_id,
      codeId: row.code_id,
      versionId: row.version_id,
      number: row.number,
      title: row.title,
      author: { id: row.author_id, name: row.author_name, avatarHash: row.author_avatar },
      submittedAt: iso(row.created_at),
      rows: why.map((item) => item.row),
      stat: codeAdminDiffStat(row.comparison_files, row.source_files, deadline),
    });
  }
  const last = rows[PAGE - 1];
  return { items, nextCursor: rows.length > PAGE && last ? `${last.cursor_time}|${last.approval_id}` : null };
}

/** Recently decided versions, including the sole-admin label from C8. */
export async function listCodeAdminDecided(
  context: CodeContext,
  page: { cursor?: string; q?: string } = {},
): Promise<{ items: CodeAdminDecided[]; nextCursor: string | null }> {
  const [at, id] = page.cursor?.split("|") ?? [];
  const after = at && id && ApprovalCursorSchema.safeParse(page.cursor).success ? { at, id } : null;
  const admin = requireCodePolicyAdmin(context);
  const rows = await sql<
    (OwnerRow & {
      code_id: string;
      version_id: string;
      number: number;
      title: string;
      approved: boolean;
      cursor_time: string;
      revoked: boolean;
      outcome: CodeAdminDecided["outcome"] | null;
      sole_admin: boolean;
      decided_by_id: string | null;
      decided_by: string | null;
      decided_at: Date;
      author_id: string | null;
      author_name: string | null;
      author_avatar: string | null;
      owner_name: string | null;
    })[]
  >`SELECT v.code_id,d.version_id,v.number,c.title,d.approved,d.outcome,d.sole_admin,d.decided_by AS decided_by_id,
      to_char(d.decided_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_time,
      EXISTS(SELECT 1 FROM code.version_revocations rev WHERE rev.version_id=v.id) AS revoked,
      COALESCE(NULLIF(u.display_name,''),u.uid) AS decided_by,d.decided_at,
      c.owner_kind,c.owner_user_id,c.owner_type,c.owner_id,c.owner_app_id,COALESCE(NULLIF(o.display_name,''),o.uid) AS owner_name,
      v.created_by AS author_id,COALESCE(NULLIF(a.display_name,''),a.uid) AS author_name,a.avatar_hash AS author_avatar
    FROM code.version_decisions d JOIN code.versions v ON v.id=d.version_id JOIN code.codes c ON c.id=v.code_id
      LEFT JOIN auth.users u ON u.id=d.decided_by LEFT JOIN auth.users a ON a.id=v.created_by
      LEFT JOIN auth.users o ON o.id=c.owner_user_id
    WHERE (${after?.at ?? null}::timestamptz IS NULL OR (d.decided_at,d.version_id)<(${after?.at ?? null}::timestamptz,${after?.id ?? null}::uuid))
    AND (${page.q ?? null}::text IS NULL OR strpos(lower(concat_ws(' ',c.title,c.owner_type,c.owner_app_id,coalesce(nullif(a.display_name,''),a.uid),coalesce(nullif(o.display_name,''),o.uid),coalesce(nullif(u.display_name,''),u.uid),'Version '||v.number)),lower(${page.q ?? null}::text))>0)
    ORDER BY d.decided_at DESC,d.version_id DESC LIMIT ${PAGE + 1}`;
  const ownerName = listOwnerName(context);
  const last = rows[PAGE - 1];
  const items = await Promise.all(
    rows.slice(0, PAGE).map(async (row) => {
      const owner = ownerOf(row);
      return {
        codeId: row.code_id,
        versionId: row.version_id,
        number: row.number,
        title: row.title,
        revoked: row.revoked,
        approved: row.approved,
        outcome: row.outcome ?? (row.approved ? "approved" : "rejected"),
        mine: row.decided_by_id === admin.id,
        author: { id: row.author_id, name: row.author_name, avatarHash: row.author_avatar },
        owner,
        ownerName: await ownerName(owner, row.owner_name),
        soleAdmin: row.sole_admin,
        decidedBy: row.decided_by,
        decidedAt: iso(row.decided_at),
      };
    }),
  );
  return { items, nextCursor: rows.length > PAGE && last ? `${last.cursor_time}|${last.version_id}` : null };
}

type OwnerRow = {
  owner_kind: CodeOwner["kind"];
  owner_user_id: string | null;
  owner_type: string | null;
  owner_id: string | null;
  owner_app_id: string | null;
};
const ownerOf = (row: OwnerRow): CodeOwner =>
  row.owner_kind === "person"
    ? { kind: "person", userId: row.owner_user_id! }
    : row.owner_kind === "resource"
      ? { kind: "resource", ref: { type: row.owner_type!, id: row.owner_id! } }
      : { kind: "app", appId: row.owner_app_id! };

export { codeAdminPermissionChanges } from "./permission-changes";

/** Internet destinations reviewed with this exact version. Secret bindings never widen this list. */
export function codeAdminInternet(manifest: CodeCheckedVersionManifest | null): string[] {
  return [...(manifest?.internet ?? [])].sort();
}

/** Catalog titles of the operations and target types a version names, in the request locale. */
export async function operationTitles(
  permissions: readonly { operation: string; target: { type: string } | null }[],
  context: CodeContext,
): Promise<CodeAdminApprovalDetail["titles"]> {
  const titles: CodeAdminApprovalDetail["titles"] = { operations: {}, types: {} };
  const apps = new Set(
    permissions.flatMap((permission) => [permission.operation, permission.target?.type ?? ""].map((id) => id.split(".")[0] ?? "")),
  );
  for (const appId of [...apps].filter(Boolean).slice(0, 20)) {
    const catalog = await getCapabilityCatalogApp(appId, context.locale, context.authority).catch(() => null);
    const manifest = catalog?.ok ? catalog.data?.manifest : null;
    if (!manifest) continue;
    for (const operation of [...manifest.queries, ...manifest.actions])
      titles.operations[`${appId}.${operation.localId}`] = operation.title;
    for (const type of manifest.types ?? []) titles.types[`${appId}.${type.localId}`] = type.title;
  }
  return titles;
}

/** One version for review: the binding, full diff rows, permission changes, and the current decision eligibility. */
export async function readCodeAdminApproval(versionId: string, context: CodeContext): Promise<CodeAdminApprovalDetail> {
  const admin = requireCodePolicyAdmin(context);
  const { locale } = codeReadModelMessages.resolve(context.locale ? [context.locale] : []);
  const [row] = await sql<
    (OwnerRow & {
      code_id: string;
      title: string;
      summary: string | null;
      activation_state: CodeAdminApprovalDetail["activationState"];
      state: Code["state"];
      number: number;
      created_by: string | null;
      created_at: Date;
      manifest: unknown;
      binding: CodeVersionBinding;
      evidence: unknown;
      explanation: string | null;
      approval_id: string | null;
      request_status: string | null;
      unexpired: boolean | null;
      approved: boolean | null;
      outcome: "approved" | "changes_requested" | "rejected" | null;
      comment: string | null;
      withdrawn: boolean;
      revoked: boolean;
      origin: CodeSubmissionOrigin;
      author_avatar: string | null;
      author_name: string | null;
      owner_name: string | null;
      sole_admin: boolean | null;
      decided_by: string | null;
      decided_by_name: string | null;
      decided_at: Date | null;
    })[]
  >`SELECT c.id AS code_id,c.title,c.state,c.owner_kind,c.owner_user_id,c.owner_type,c.owner_id,c.owner_app_id,
      v.number,v.created_by,v.created_at,v.manifest,s.binding,s.evidence,s.approval_id,s.origin,s.summary,
      (SELECT act.state FROM code.activations act WHERE act.code_id=c.id AND act.version_id=v.id ORDER BY act.created_at DESC,act.id DESC LIMIT 1) AS activation_state,
      (SELECT avatar_hash FROM auth.users WHERE id=v.created_by) AS author_avatar,
      (SELECT COALESCE(NULLIF(display_name,''),uid) FROM auth.users WHERE id=v.created_by) AS author_name,
      (SELECT COALESCE(NULLIF(display_name,''),uid) FROM auth.users WHERE id=c.owner_user_id) AS owner_name,
      (SELECT COALESCE(NULLIF(display_name,''),uid) FROM auth.users WHERE id=d.decided_by) AS decided_by_name,
      EXISTS(SELECT 1 FROM code.version_revocations rev WHERE rev.version_id=v.id) AS revoked,
      EXISTS(SELECT 1 FROM code.version_withdrawals w WHERE w.version_id=v.id) AS withdrawn,r.status AS request_status,
      (SELECT e.text FROM code.version_explanations e WHERE e.version_id=v.id AND e.locale=${locale}) AS explanation,(r.expires_at>now()) AS unexpired,
      d.approved,d.outcome,d.comment,d.sole_admin,d.decided_by,d.decided_at
    FROM code.versions v JOIN code.codes c ON c.id=v.code_id JOIN code.version_submissions s ON s.version_id=v.id
      LEFT JOIN approvals.requests r ON r.id=s.approval_id LEFT JOIN code.version_decisions d ON d.version_id=v.id
    WHERE v.id=${versionId}::uuid`;
  if (!row) throw new CodeDataError("NOT_FOUND", "Code version not found.");
  const owner = ownerOf(row);
  const manifest = parseManifest(row.manifest);
  let files: CodeVersionDiffFile[] | null = null;
  let staleComparison = false;
  try {
    const [baseline] = await sql<{ id: string | null }[]>`SELECT COALESCE(b.version_id,c.active_version_id) AS id FROM code.codes c
      LEFT JOIN code.version_baselines b ON b.code_id=c.id WHERE c.id=${row.code_id}`;
    const comparedId = row.approved !== null ? row.binding.comparisonVersionId : (baseline?.id ?? null);
    const [source, before] = await Promise.all([
      readCodeAdminVersionSource(row.code_id, versionId, context),
      comparedId ? readCodeAdminVersionSource(row.code_id, comparedId, context) : null,
    ]);
    const sourceFiles = (source: CodeAdminVersionSource | null): CodeSourceFiles =>
      Object.fromEntries((source?.files ?? []).map((file) => [file.path, file.lines.map((line) => line.text).join("\n")]));
    files = codeVersionDiff(sourceFiles(before), sourceFiles(source));
    staleComparison = comparedId !== row.binding.comparisonVersionId;
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    files = null;
  }
  const comparisonId = row.binding.comparisonVersionId;
  const [comparison] = comparisonId
    ? await sql<{ number: number; manifest: unknown; evidence: unknown; decided_at: Date | null; decided_by: string | null }[]>`
      SELECT v.number,v.manifest,s.evidence,d.decided_at,COALESCE(NULLIF(u.display_name,''),u.uid) AS decided_by FROM code.versions v
        LEFT JOIN code.version_submissions s ON s.version_id=v.id
        LEFT JOIN code.version_decisions d ON d.version_id=v.id AND d.approved LEFT JOIN auth.users u ON u.id=d.decided_by
      WHERE v.id=${comparisonId}::uuid`
    : [];
  const [newer] = await sql<{ id: string; number: number; author: string | null; created_at: Date }[]>`
    SELECT v.id,v.number,COALESCE(NULLIF(u.display_name,''),u.uid) AS author,v.created_at FROM code.versions v
      LEFT JOIN auth.users u ON u.id=v.created_by
    WHERE v.code_id=${row.code_id} AND v.number>${row.number} ORDER BY v.number DESC LIMIT 1`;
  let canApprove = false;
  let soleAdminNotice: string | null = null;
  const pending = row.request_status === "pending" && row.unexpired === true && row.approved === null;
  if (pending && row.approval_id) {
    const { items } = await listPending({ approverUserId: admin.id, id: row.approval_id, roleContext: roleContext(context), limit: 1 });
    const item = items[0];
    if (item) {
      canApprove = item.canApprove;
      soleAdminNotice = presentPendingApproval(item, [], undefined, context.locale).soleAdminNotice ?? null;
    }
  }
  const permissions = manifest
    ? codeAdminPermissionChanges(manifest.permissions, comparison ? (parseManifest(comparison.manifest)?.permissions ?? []) : null)
    : [];
  const comparisonManifest = comparison ? parseManifest(comparison.manifest) : null;
  const names = await readModelNames([...(manifest ? [manifest] : []), ...(comparisonManifest ? [comparisonManifest] : [])], context);
  const textReadable = manifest !== null && canReadVersionText(manifest, names);
  const evidence = restrictVersionEvidence(parseEvidence(row.evidence), textReadable, context.locale ?? "en");
  const trialOperations = (evidence?.trial?.calls ?? []).map((call) => ({ operation: call.operation, target: null }));
  const comparisonEvidence = restrictVersionEvidence(
    comparison ? parseEvidence(comparison.evidence) : null,
    comparisonManifest !== null && canReadVersionText(comparisonManifest, names),
    context.locale ?? "en",
  );
  const comparedOperations = (comparisonEvidence?.trial?.calls ?? []).map((call) => ({ operation: call.operation, target: null }));
  const authorName = row.author_name;
  const decidedByName = row.decided_by_name;
  const ownerName = owner.kind === "person" ? row.owner_name : await reviewOwnerName(owner, context);
  const [previous] = await sql<{ version_id: string; number: number; comment: string }[]>`SELECT d.version_id,v.number,d.comment
    FROM code.version_decisions d JOIN code.versions v ON v.id=d.version_id
    WHERE v.code_id=${row.code_id} AND v.number=(SELECT max(number) FROM code.versions WHERE code_id=${row.code_id} AND number<${row.number}) AND d.outcome='changes_requested' AND d.decided_by=${admin.id}::uuid
    ORDER BY v.number DESC LIMIT 1`;
  const previousComments = previous
    ? await readCodeReviewComments({ codeId: row.code_id, versionId: previous.version_id, limit: 20 }, false)
    : null;
  const [active] = await sql<
    { id: string; number: number }[]
  >`SELECT v.id,v.number FROM code.codes c JOIN code.versions v ON v.id=c.active_version_id WHERE c.id=${row.code_id}`;
  return {
    origin: row.origin,
    comments: await readCodeReviewComments({ codeId: row.code_id, versionId, limit: 20 }, true),
    activeVersion: active ?? null,
    activationState: row.activation_state,
    canUpdate: Boolean(
      canApprove &&
        pending &&
        !newer &&
        !staleComparison &&
        files &&
        row.state === "active" &&
        active &&
        active.number < row.number &&
        context.authority.credentialProof &&
        canRepairAppAccess(context.authority) &&
        (owner.kind !== "person" || (owner.userId === admin.id && context.authority.credentialKind === "session")) &&
        (await createCodeResourceContext(context).permissions.require(codeActivation, row.code_id, "write")).ok,
    ),
    access: permissions
      .filter((entry) => entry.change !== "removed")
      .map(({ operation, target, file, line }) => {
        const action = names.operation(operation);
        const place = names.target(target ?? { type: "app", id: operation.split(".")[0]! });
        return { title: action.title, area: place.name, kind: action.kind, policyRow: action.policyRow, file, line };
      }),
    pages:
      manifest?.entrypoints.flatMap(({ route, file, line }) =>
        route
          ? [
              {
                file,
                line,
                method: route.method,
                path: route.path,
                public: route.public,
                ownerData: route.audience === "owner-data",
                scripts: !!route.scripts,
              },
            ]
          : [],
      ) ?? [],
    previousChangesRequest:
      previous && previousComments
        ? {
            versionId: previous.version_id,
            number: previous.number,
            message: previous.comment,
            comments: previousComments.items,
            nextBefore: previousComments.nextBefore,
          }
        : null,
    approvalId: row.approval_id,
    status: row.revoked
      ? "revoked"
      : row.withdrawn
        ? "withdrawn"
        : row.approved === true
          ? "approved"
          : row.approved === false
            ? (row.outcome ?? "rejected")
            : row.approval_id === null
              ? "submitted"
              : pending
                ? "pending"
                : row.request_status === "cancelled"
                  ? "superseded"
                  : "expired",
    code: { id: row.code_id, title: row.title, owner, state: row.state },
    summary: textReadable ? row.summary : null,
    ownerName,
    version: { id: versionId, number: row.number, submittedAt: iso(row.created_at), author: { id: row.created_by, name: authorName } },
    binding: row.binding,
    comparison:
      comparisonId && comparison
        ? {
            versionId: comparisonId,
            number: comparison.number,
            decidedAt: comparison.decided_at ? iso(comparison.decided_at) : null,
            decidedBy: comparison.decided_by,
          }
        : null,
    files,
    staleComparison,
    permissions,
    why: manifest ? await whyRows(owner, row.created_by, manifest.policyRows) : [],
    ai: manifest?.ai ?? false,
    automations: manifest
      ? await describeCodeAutomations(
          manifest.entrypoints,
          automationOwner(owner, row.code_id),
          catalogCache(context.locale ?? "en"),
          await coreSettings.get<string>("app.timezone"),
        )
      : [],
    newer: newer ? { versionId: newer.id, number: newer.number, author: newer.author, submittedAt: iso(newer.created_at) } : null,
    canApprove,
    own: row.created_by === admin.id,
    soleAdminNotice,
    decision: row.decided_at
      ? {
          approved: row.approved === true,
          outcome: row.outcome ?? (row.approved ? "approved" : "rejected"),
          comment: row.comment,
          soleAdmin: row.sole_admin === true,
          decidedBy: row.decided_by,
          decidedAt: iso(row.decided_at),
          label: "",
          decidedByName,
        }
      : null,
    database: manifest?.database === true,
    internet: codeAdminInternet(manifest),
    secrets: manifest?.secrets ?? [],
    evidence,
    comparisonEvidence,
    explanation:
      row.explanation && !textReadable
        ? codeReadModelMessages.resolve(context.locale ? [context.locale] : []).t.restricted
        : row.explanation,
    titles: await operationTitles([...permissions, ...trialOperations, ...comparedOperations], context),
    authorAvatarHash: row.author_avatar,
    readModel: manifest
      ? presentCodeVersion({
          // Administration names no person's chat: the bound chat stays private to its owner.
          personal: owner.kind === "person",
          viewerIsOwner: owner.kind === "person" && owner.userId === admin.id,
          ...(owner.kind === "person" && owner.userId !== admin.id ? { runsAs: { name: ownerName } } : {}),
          versionId,
          number: row.number,
          submittedAt: iso(row.created_at),
          manifest,
          comparison: comparisonManifest,
          comparisonAvailable: comparisonId === null || comparisonManifest !== null,
          explanation: row.explanation,
          evidence: parseEvidence(row.evidence),
          names,
          locale,
          limits: { cases: await codeSettings.get("core.code.test_cases") },
        })
      : null,
  };
}

type CodeListRow = OwnerRow & {
  id: string;
  title: string;
  state: Code["state"];
  pause_reason: string | null;
  paused_by_name: string | null;
  owner_name: string | null;
  waiting: boolean;
  pending_id: string | null;
  pending_number: number | null;
  author_name: string | null;
  reported: boolean;
  last_run_at: Date | null;
  last_run_state: CodeRun["state"] | null;
  last_trigger: CodeRun["trigger"] | null;
  created_at: Date;
  active_number: number | null;
};
const mapListRow = (row: CodeListRow): CodeAdminCode => ({
  id: row.id,
  title: row.title,
  owner: ownerOf(row),
  ownerName: row.owner_name,
  state: row.state,
  status: row.state === "deleting" || row.state === "paused" ? row.state : row.waiting ? "waiting" : row.state,
  activeVersionNumber: row.active_number,
  pending: row.pending_id && row.pending_number !== null ? { id: row.pending_id, number: row.pending_number } : null,
  createdBy: row.author_name,
  reported: row.reported,
  pauseReason: row.pause_reason,
  pausedByName: row.paused_by_name,
  lastRun:
    row.last_run_at && row.last_run_state && row.last_trigger
      ? { at: iso(row.last_run_at), state: row.last_run_state, trigger: row.last_trigger }
      : null,
});
/** A Cloud-admin role grants no target context for a resource owner's title. */
const withPlaceNames = async (items: CodeAdminCode[], _context: CodeContext): Promise<CodeAdminCode[]> =>
  items.map((item) => (item.owner.kind === "resource" ? { ...item, ownerName: null } : item));

const codeListBase =
  () => sql`SELECT c.id,c.title,c.state,c.pause_reason,c.created_at,c.service_account_id,c.owner_kind,c.owner_user_id,c.owner_type,c.owner_id,c.owner_app_id,
    COALESCE(NULLIF(u.display_name,''),u.uid) AS owner_name,
    CASE WHEN c.state='paused' AND c.pause_reason='manual' THEN (
      SELECT COALESCE(NULLIF(trim(p.display_name),''),NULLIF(trim(concat_ws(' ',p.given_name,p.sn)),''))
      FROM audit.events e JOIN auth.users p ON p.id=e.actor_user_id
      WHERE e.target_type='code' AND e.target_id=c.id AND e.created_at=c.paused_at
        AND e.action='core.code.paused' AND e.outcome='allowed' ORDER BY e.id DESC LIMIT 1
    ) END AS paused_by_name,
    COALESCE(NULLIF(author.display_name,''),author.uid) AS author_name,
    pending.id IS NOT NULL AS waiting,pending.id AS pending_id,pending.number AS pending_number,
    EXISTS(SELECT 1 FROM code.page_reports report WHERE report.code_id=c.id AND report.state='open') AS reported,
    last.created_at AS last_run_at,last.state AS last_run_state,last.trigger AS last_trigger,active.number AS active_number
  FROM code.codes c LEFT JOIN auth.users u ON u.id=c.owner_user_id
    LEFT JOIN auth.users author ON author.id=c.created_by
    LEFT JOIN LATERAL (SELECT v.id,v.number FROM code.version_submissions s JOIN approvals.requests r ON r.id=s.approval_id
      JOIN code.versions v ON v.id=s.version_id
      WHERE v.code_id=c.id AND s.code_id=v.code_id AND r.status='pending' AND r.expires_at>now() ORDER BY r.created_at DESC,r.id DESC LIMIT 1) pending ON true
    LEFT JOIN LATERAL (SELECT created_at,state,trigger FROM code.runs r WHERE r.code_id=c.id ORDER BY created_at DESC,id DESC LIMIT 1) last ON true
    LEFT JOIN code.versions active ON active.id=c.active_version_id`;
const codeListSelect =
  () => sql`SELECT b.*,CASE WHEN b.state IN ('deleting','paused') THEN b.state WHEN b.waiting THEN 'waiting' ELSE b.state END AS status
  FROM (${codeListBase()}) b`;

/** All Code of this installation, title-ordered with an opaque cursor. Cloud admins see every Code (modell 7). */
export async function listCodeAdminCodes(
  filter: CodeAdminCodeFilter & { cursor?: string },
  context: CodeContext,
): Promise<{ items: CodeAdminCode[]; total: number; owners: number; nextCursor: string | null }> {
  requireCodePolicyAdmin(context);
  const after = filter.cursor ? decodeCodeAdminCursor(filter.cursor) : null;
  const status = filter.status ?? null;
  const app = filter.app ?? null;
  const q = filter.q?.trim() ? `%${filter.q.trim().replace(/[\\%_]/g, (char) => `\\${char}`)}%` : null;
  const where = () => sql`(${status}::text IS NULL OR x.status=${status})
    AND (${app}::text IS NULL OR (${app}='person' AND x.owner_kind='person') OR x.owner_app_id=${app} OR split_part(x.owner_type,'.',1)=${app})
    AND (NOT ${filter.reported === true}::boolean OR x.reported)
    AND (${q}::text IS NULL OR x.title ILIKE ${q} OR x.owner_name ILIKE ${q} OR x.author_name ILIKE ${q} OR x.owner_app_id ILIKE ${q} OR x.owner_type ILIKE ${q})`;
  const rows = await sql<CodeListRow[]>`SELECT * FROM (${codeListSelect()}) x WHERE ${where()}
    AND (${after?.title ?? null}::text IS NULL OR (lower(x.title),x.id) > (lower(${after?.title ?? null}),${after?.id ?? null}))
    ORDER BY lower(x.title),x.id LIMIT ${PAGE + 1}`;
  const [count] = await sql<{ total: number; owners: number }[]>`SELECT count(*)::int AS total,
      count(DISTINCT COALESCE(x.owner_user_id::text,x.owner_type||':'||x.owner_id,x.owner_app_id))::int AS owners
    FROM (${codeListSelect()}) x WHERE ${where()}`;
  const items = await withPlaceNames(rows.slice(0, PAGE).map(mapListRow), context);
  const last = items.at(-1);
  return {
    items,
    total: count?.total ?? 0,
    owners: count?.owners ?? 0,
    nextCursor: rows.length > PAGE && last ? encodeCodeAdminCursor({ title: last.title, id: last.id }) : null,
  };
}
export const encodeCodeAdminCursor = (value: { title: string; id: string }) => Buffer.from(JSON.stringify(value)).toString("base64url");
export const decodeCodeAdminCursor = (value: string): { title: string; id: string } | null => {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, "base64url").toString());
    const cursor = z.object({ title: z.string(), id: CodeIdSchema }).safeParse(parsed);
    return cursor.success ? cursor.data : null;
  } catch {
    return null;
  }
};

/** One Code for the detail column: versions with decisions, recent runs and pending cleanup. */
export async function readCodeAdminCode(codeId: string, context: CodeResourceContext): Promise<CodeAdminCodeDetail> {
  requireCodePolicyAdmin(context);
  await requireCodeView(codeId, context);
  const [row] = await sql<(CodeListRow & { service_account_handle: string | null })[]>`
    SELECT x.*,a.handle AS service_account_handle FROM (${codeListSelect()}) x
    LEFT JOIN auth.service_accounts a ON a.id=x.service_account_id WHERE x.id=${codeId}`;
  if (!row) throw new CodeDataError("NOT_FOUND", "Code not found.");
  const [versions, runs, cleanup, [named]] = await Promise.all([
    listCodeVersions({ codeId, limit: 10 }, context),
    listCodeRuns({ codeId, limit: 10 }, context),
    listCodeCleanupJobs({ codeId, limit: 20 }, context),
    withPlaceNames([mapListRow(row)], context),
  ]);
  const code = named ?? mapListRow(row);
  const authors = await userNames(versions.items.flatMap(({ version }) => version.createdBy ?? []));
  const last = runs.items.find((run) => run.state === "succeeded" || run.state === "failed");
  return {
    code: {
      ...code,
      createdAt: iso(row.created_at),
      serviceAccountHandle: row.service_account_handle,
    },
    versions: versions.items.map((item) => ({
      ...item,
      authorName: item.version.createdBy ? (authors.get(item.version.createdBy) ?? null) : null,
    })),
    runs: await withRunAutomations(runs.items, code.owner, codeId, context),
    cleanup: cleanup.items,
    database: await readCodeDatabaseUsage(codeId, undefined, context.signal),
    pendingVersionId: code.pending?.id ?? null,
    refusal:
      code.owner.kind === "app" && last?.state === "failed" && last.firstRefusedCallOrdinal ? await appCodeRefusal(last, context) : null,
  };
}

/** Describes a Code's places as the Code page does: its own place unnamed, everything else by type and ID. */
const automationOwner = (owner: CodeOwner, codeId: string) => (owner.kind === "resource" ? { ref: owner.ref, title: "" } : { codeId });

/** Each run with its automation from the version it ran, so it reads like the Code page's automation; no app is asked. */
async function withRunAutomations(
  runs: CodeRun[],
  owner: CodeOwner,
  codeId: string,
  context: CodeContext,
): Promise<CodeAdminCodeDetail["runs"]> {
  const ids = [...new Set(runs.map((run) => run.versionId))];
  if (!ids.length) return runs;
  const rows = await sql<{ id: string; manifest: unknown }[]>`SELECT id,manifest FROM code.versions
    WHERE code_id=${codeId} AND id=ANY(${sql.array(ids, "uuid")})`;
  const catalog = catalogCache(context.locale ?? "en");
  const timeZone = await coreSettings.get<string>("app.timezone");
  const named = new Map<string, CodeAutomationView>();
  for (const row of rows) {
    const used = new Set(runs.filter((run) => run.versionId === row.id).map((run) => run.entrypoint));
    const entrypoints = parseManifest(row.manifest)?.entrypoints.filter((entry) => used.has(entry.entrypoint)) ?? [];
    for (const automation of await describeCodeAutomations(entrypoints, automationOwner(owner, codeId), catalog, timeZone))
      named.set(`${row.id}\u0000${automation.entrypoint}`, automation);
  }
  return runs.map((run) => {
    const automation = named.get(`${run.versionId}\u0000${run.entrypoint}`);
    return automation ? { ...run, automation } : run;
  });
}

/** Reads the refused call once; Core returns it only to editors of the Code, and nobody here asks the target's app. */
async function appCodeRefusal(run: CodeRun, context: CodeResourceContext): Promise<NonNullable<CodeAdminCodeDetail["refusal"]>> {
  const read = await readCodeRun({ codeId: run.codeId, runId: run.id }, context).catch(() => null);
  const call = read?.contents?.firstRefusedCall ?? null;
  return {
    editor: Boolean(read?.contents),
    refusal: {
      kind: "target_refused",
      runId: run.id,
      versionId: run.versionId,
      call: call ? await presentRefusedCall(call, { codeId: run.codeId }, catalogCache(context.locale ?? "en")) : null,
    },
  };
}

/** One version's complete source as whole-file rows for CodeDiff, read-only. A Cloud admin may read every version of every Code (modell 7). */
export type CodeAdminVersionSource = {
  versionId: string;
  number: number;
  bundleHash: string;
  files: CodeVersionDiffFile[];
};
export async function readCodeAdminVersionSource(codeId: string, versionId: string, context: CodeContext): Promise<CodeAdminVersionSource> {
  requireCodePolicyAdmin(context);
  const [row] = await sql<{ number: number; bundle_hash: string; source_files: CodeSourceFiles }[]>`
    SELECT number,bundle_hash,source_files FROM code.versions WHERE id=${versionId}::uuid AND code_id=${codeId}`;
  if (!row) throw new CodeDataError("NOT_FOUND", "Code version not found.");
  return {
    versionId,
    number: row.number,
    bundleHash: row.bundle_hash,
    files: Object.keys(row.source_files)
      .sort()
      .map((path) => ({ path, lines: (row.source_files[path] ?? "").split("\n").map((text) => ({ kind: "add" as const, text })) })),
  };
}

export { CodeExplanationUnavailableError } from "./read-model/explanation";
/** Only the approval review may generate/read an administrator's source explanation. */
export async function explainCodeVersion(
  versionId: string,
  context: CodeContext,
  generate: typeof runAiStructured = runAiStructured,
): Promise<{ text: string }> {
  requireCodePolicyAdmin(context);
  const [row] = await sql<{ manifest: unknown }[]>`SELECT manifest FROM code.versions WHERE id=${versionId}::uuid`;
  if (!row) throw new CodeDataError("NOT_FOUND", "Code version not found.");
  const manifest = CodeCheckedVersionManifestSchema.parse(row.manifest);
  const names = await readModelNames([manifest], context);
  const targets = [
    ...manifest.permissions.map((permission) => permission.target ?? { type: "app", id: permission.operation.split(".")[0]! }),
    ...manifest.entrypoints.flatMap((entry) => (entry.event ? [entry.event.place] : [])),
  ];
  if (!targets.every((target) => names.target(target).readable))
    return { text: codeReadModelMessages.resolve(context.locale ? [context.locale] : []).t.restricted };
  return storeCodeVersionExplanation(versionId, context, generate);
}

/** The policy with group names and usage per classification, for the editor. */
export async function readCodeAdminPolicy(context: CodeContext): Promise<CodeAdminPolicy> {
  requireCodePolicyAdmin(context);
  return sql.begin(async (tx) => {
    await tx`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY`;
    const policy = await readCodePolicySnapshot(tx);
    const usageRows = await tx<{ row: string; count: number }[]>`SELECT row,count(DISTINCT c.id)::int AS count
      FROM code.codes c JOIN code.versions v ON v.id=c.active_version_id
        CROSS JOIN LATERAL jsonb_array_elements_text(CASE WHEN jsonb_typeof(v.manifest->'policyRows')='array' THEN v.manifest->'policyRows' ELSE '[]'::jsonb END) row
      WHERE c.state IN ('active','paused') GROUP BY row`;
    const ruleGroups = [...new Set(policy.definition.rules.flatMap((rule) => (rule.groupId ? [rule.groupId] : [])))];
    const groups = ruleGroups.length
      ? await tx<{ id: string; name: string; members: number; parents: string[] }[]>`SELECT g.id,g.name,
          (SELECT count(*)::int FROM auth.user_groups_v2 m WHERE m.group_id=g.id) AS members,
          ARRAY(SELECT p.name FROM auth.group_groups_v2 e JOIN auth.groups p ON p.id=e.parent_group_id AND p.provider=g.provider
            WHERE e.child_group_id=g.id ORDER BY p.name) AS parents
        FROM auth.groups g WHERE g.id=ANY(${tx.array(ruleGroups, "uuid")}) ORDER BY lower(g.name)`
      : [];
    const [updatedBy] = policy.updatedBy
      ? await tx<
          { name: string }[]
        >`SELECT COALESCE(NULLIF(display_name,''),uid) AS name FROM auth.users WHERE id=${policy.updatedBy}::uuid`
      : [];
    const usage: Partial<Record<CodePolicyRow, number>> = {};
    for (const entry of usageRows) {
      const row = CodePolicyRowSchema.safeParse(entry.row);
      if (row.success) usage[row.data] = entry.count;
    }
    return {
      policy,
      updatedByName: updatedBy?.name ?? null,
      usage,
      groups: groups.map((group) => ({
        ...group,
        rules: policy.definition.rules.filter((rule) => rule.groupId === group.id).length,
      })),
    };
  });
}

/** The effective table for one person, with group names for the deciding rule. */
export async function readCodeAdminEffective(userId: string, context: CodeContext): Promise<CodeAdminEffective> {
  requireCodePolicyAdmin(context);
  const name = await userName(userId);
  if (!name) throw new CodeDataError("NOT_FOUND", "Person not found.");
  const policy = await readCodePolicySnapshot();
  const membership = await readCodePolicyGroups(userId);
  const names = await groupNames([
    ...new Set([...membership.groups.map((group) => group.id), ...membership.ancestors.map((edge) => edge.ancestorId)]),
  ]);
  const owner: CodeOwner = { kind: "person", userId };
  return {
    person: { id: userId, name },
    groups: membership.groups.map((group) => ({
      id: group.id,
      name: names.get(group.id) ?? group.id,
      parents: membership.ancestors
        .filter((edge) => edge.groupId === group.id && edge.ancestorId !== group.id)
        .map((edge) => names.get(edge.ancestorId) ?? edge.ancestorId),
    })),
    rows: CODE_POLICY_ROWS.map((row) => {
      const result = effective(row, owner, policy.definition, membership);
      return { row, value: result.value, source: result.source, groups: result.groupIds.map((id) => names.get(id) ?? id) };
    }),
  };
}

/** Waiting cleanup jobs (C10) across all Code. */
export async function listCodeAdminCleanup(
  context: CodeContext,
  page: { cursor?: string } = {},
): Promise<{ items: CodeCleanupJob[]; nextCursor: string | null }> {
  return listCodeCleanupJobs({ limit: 50, ...(page.cursor ? { cursor: page.cursor } : {}) }, context);
}

/** Runner capacity (C13) for the replaceable runner section. */
export async function readCodeAdminRunners(context: CodeContext): Promise<CodeRunnerMetrics> {
  requireCodePolicyAdmin(context);
  return readCodeRunnerMetrics(context, { limit: 50 });
}

/** Owner names for policy impact items, so the confirmation names who is affected. */
export async function codeAdminOwnerNames(codeIds: readonly string[], context: CodeContext): Promise<Record<string, string | null>> {
  requireCodePolicyAdmin(context);
  if (!codeIds.length) return {};
  const rows = await sql<{ id: string; name: string | null }[]>`SELECT c.id,
      CASE WHEN c.owner_kind='person' THEN COALESCE(NULLIF(u.display_name,''),u.uid) ELSE NULL END AS name
    FROM code.codes c LEFT JOIN auth.users u ON u.id=c.owner_user_id WHERE c.id=ANY(${sql.array([...codeIds], "text")})`;
  return Object.fromEntries(rows.map((row) => [row.id, row.name]));
}

/** One saved policy change from the audit, newest first: who, when, and each changed row with old → new. */
export type CodeAdminPolicyChange = {
  at: string;
  by: string | null;
  revision: number | null;
  preset: { before: string; after: string } | null;
  changes: { group: string | null; row: CodePolicyRow; before: CodePolicyValue | null; after: CodePolicyValue | null }[];
};
const PolicyAuditSchema = z.object({
  revision: z.number().int().optional(),
  preset: CodePolicyPresetSchema.optional(),
  previousPreset: CodePolicyPresetSchema.optional(),
  changes: z
    .record(
      z.string(),
      z.record(z.string(), z.object({ before: CodePolicyValueSchema.nullable(), after: CodePolicyValueSchema.nullable() })),
    )
    .optional(),
});

/** Policy history from the existing audit entries of `core.code.policy.updated`; Code keeps no own history store. */
export async function readCodeAdminPolicyHistory(context: CodeContext, limit = 10): Promise<CodeAdminPolicyChange[]> {
  return (await readCodeAdminPolicyHistoryPage(context, { limit })).items;
}

/** The sentence for each change that a service account made ("Anna via Backup script"); a person's own change has none. */
async function policyAccounts(
  changes: readonly { accountId: string | null | undefined; personId: string | null; signInName: string | null }[],
  context: CodeContext,
): Promise<(string | null)[]> {
  if (!changes.some((change) => change.accountId)) return changes.map(() => null);
  const named = await resolveHistoryActors(
    changes.map(({ accountId, personId, signInName }) =>
      accountId ? { account: { kind: "service_account", id: accountId }, personId, signInName } : {},
    ),
    { locale: context.locale },
  );
  return named.map((actor) => actor && historyActorLabel(actor, context.locale));
}

/** One page of policy changes, newest first; `nextPage` is the page with older changes, when there are any. */
export async function readCodeAdminPolicyHistoryPage(
  context: CodeContext,
  options: { page?: number; limit?: number } = {},
): Promise<{ items: CodeAdminPolicyChange[]; nextPage: number | null }> {
  requireCodePolicyAdmin(context);
  const pageNumber = Math.max(1, Math.min(options.page ?? 1, 1000));
  const page = await audit.list({
    filter: { action: "core.code.policy.updated" },
    pagination: { page: pageNumber, perPage: options.limit ?? 10 },
  });
  const parsed = page.items.map((event) => ({ event, metadata: PolicyAuditSchema.safeParse(event.metadata) }));
  const groupIds = parsed.flatMap(({ metadata }) =>
    Object.keys(metadata.success ? (metadata.data.changes ?? {}) : {}).filter((key) => key !== "default"),
  );
  const names = await groupNames([...new Set(groupIds)].filter((id) => /^[0-9a-f-]{36}$/i.test(id)));
  const people = await userNames(parsed.flatMap(({ event }) => event.actor.userId ?? []));
  const accounts = await policyAccounts(
    page.items.map(({ actor }) => ({
      accountId: actor.account?.kind === "service_account" ? actor.account.id : null,
      personId: actor.userId,
      signInName: actor.uid,
    })),
    context,
  );
  const items = parsed.map(({ event, metadata }, index) =>
    policyChange({
      at: event.createdAt,
      by: accounts[index] ?? (event.actor.userId ? people.get(event.actor.userId) : null) ?? event.actor.uid,
      metadata,
      groupName: (id) => names.get(id),
    }),
  );
  return { items, nextPage: page.hasNext ? pageNumber + 1 : null };
}

/** One audit entry of a policy change as the area reads it: who, when, the preset and each changed row. */
function policyChange(entry: {
  at: string;
  by: string | null;
  metadata: ReturnType<typeof PolicyAuditSchema.safeParse>;
  groupName: (id: string) => string | undefined;
}): CodeAdminPolicyChange {
  const data = entry.metadata.success ? entry.metadata.data : {};
  return {
    at: entry.at,
    by: entry.by,
    revision: data.revision ?? null,
    preset:
      data.preset && data.previousPreset && data.preset !== data.previousPreset
        ? { before: data.previousPreset, after: data.preset }
        : null,
    changes: Object.entries(data.changes ?? {}).flatMap(([group, rows]) =>
      Object.entries(rows).flatMap(([row, change]) => {
        const parsedRow = CodePolicyRowSchema.safeParse(row);
        return parsedRow.success
          ? [
              {
                group: group === "default" ? null : (entry.groupName(group) ?? group),
                row: parsedRow.data,
                before: change.before,
                after: change.after,
              },
            ]
          : [];
      }),
    ),
  };
}

/**
 * The newest policy changes beside the policy ("Zuletzt geändert"), in one statement: the entries walk
 * `idx_audit_events_action (action, created_at DESC)`, the actor's name comes from a join and the names of the groups
 * an entry changed from one subquery per entry over at most a handful of keys. No count, no paging: the page links
 * to Verlauf for more. Only a change that a service account made needs the names of its accounts in addition.
 */
export async function readCodeAdminRecentPolicyChanges(context: CodeContext, limit = 3): Promise<CodeAdminPolicyChange[]> {
  requireCodePolicyAdmin(context);
  const rows = await sql<
    {
      created_at: Date | string;
      metadata: unknown;
      by_name: string | null;
      actor_user_id: string | null;
      actor_uid: string | null;
      service_account_id: string | null;
      group_names: Record<string, string> | null;
    }[]
  >`SELECT e.created_at,e.metadata,COALESCE(NULLIF(u.display_name,''),u.uid,e.actor_uid) AS by_name,e.actor_user_id,e.actor_uid,
      CASE WHEN e.actor_account_kind='service_account' THEN e.actor_account_id END AS service_account_id,
      (SELECT jsonb_object_agg(g.id::text,g.name) FROM auth.groups g
        WHERE g.id IN (SELECT k::uuid FROM jsonb_object_keys(CASE WHEN jsonb_typeof(e.metadata->'changes')='object'
            THEN e.metadata->'changes' ELSE '{}'::jsonb END) k
          WHERE k ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')) AS group_names
    FROM audit.events e LEFT JOIN auth.users u ON u.id=e.actor_user_id
    WHERE e.action='core.code.policy.updated'
    ORDER BY e.created_at DESC,e.id DESC LIMIT ${Math.max(1, Math.min(limit, 10))}`;
  const accounts = await policyAccounts(
    rows.map((row) => ({ accountId: row.service_account_id, personId: row.actor_user_id, signInName: row.actor_uid })),
    context,
  );
  return rows.map((row, index) =>
    policyChange({
      at: iso(row.created_at),
      by: accounts[index] ?? row.by_name,
      metadata: PolicyAuditSchema.safeParse(row.metadata),
      groupName: (id) => row.group_names?.[id],
    }),
  );
}

/** An unavailable owner must not hide the Code review; omit its name until its authorized reader answers. */
async function reviewOwnerName(owner: CodeOwner, context: CodeContext) {
  try {
    return (await readCodeOwner(owner, context))?.title ?? null;
  } catch (error) {
    if (error instanceof CodeOwnerUnavailableError) return null;
    throw error;
  }
}
