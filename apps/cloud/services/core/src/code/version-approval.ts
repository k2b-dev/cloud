import { ApprovalDecisionConflictError, approvalArgsDigest } from "@k2b/cloud/services/approvals";
import type { SQL } from "bun";
import type { z } from "zod";
import { CodeDataError } from "./access";
import type { Code, CodeSourceFiles } from "./contracts";
import { readCodePolicyGroups, readCodePolicySnapshot } from "./policy";
import type { CodePolicy, CodePolicyRow } from "./policy-contracts";
import { type CodePolicyGroups, effective } from "./policy-effective";
import { codeBundleHash, codeSourceHash } from "./store";
import { CodeCheckedVersionManifestSchema, type CodeVersionBinding } from "./version-contracts";

/** Stable refusal codes for CLI, chat tools and activation. Conflict details contain the current full comparison. */
export type CodeVersionErrorCode =
  | "code_version_unavailable"
  | "code_version_conflict"
  | "code_hash_mismatch"
  | "code_comparison_stale"
  | "code_unattended_forbidden"
  | "code_sends_not_yet"
  | "code_approval_required"
  | "code_approval_revoked"
  | "code_policy_never"
  | "code_version_stale"
  | "code_manifest_invalid";
/** A version refusal returned unchanged by capabilities and as 409 by shared decision routes. */
export class CodeVersionError extends ApprovalDecisionConflictError<CodeVersionErrorCode> {}
export type Snapshot = {
  id: string;
  source_files: CodeSourceFiles;
  bundle: string;
  source_hash: string;
  bundle_hash: string;
  manifest: unknown;
  created_by: string | null;
};
export async function versionSnapshot(codeId: string, versionId: string, db: SQL): Promise<Snapshot> {
  const [version] = await db<Snapshot[]>`SELECT * FROM code.versions WHERE code_id=${codeId} AND id=${versionId}::uuid`;
  if (!version) throw new CodeDataError("NOT_FOUND", "Code version not found.");
  return version;
}
export function manifestFor(version: Snapshot) {
  const parsed = CodeCheckedVersionManifestSchema.safeParse(version.manifest);
  if (!parsed.success) throw new CodeVersionError("code_manifest_invalid", "A complete checker manifest is required.");
  const manifest = parsed.data;
  if (
    codeSourceHash(version.source_files, manifest.entry) !== version.source_hash ||
    codeBundleHash(version.bundle) !== version.bundle_hash ||
    manifest.hashes.source !== version.source_hash ||
    manifest.hashes.bundle !== version.bundle_hash
  )
    throw new CodeVersionError("code_hash_mismatch", "Source or bundle hash does not match the immutable version.");
  return manifest;
}
/** The immutable approval projection shared by execution validation and compact version-card reads. */
export type CodeVersionApprovalEvidence = {
  version: Pick<Snapshot, "source_hash" | "bundle_hash" | "manifest">;
  manifest: z.infer<typeof CodeCheckedVersionManifestSchema>;
  submitted: boolean;
  withdrawn: boolean;
  decision: { approved: boolean; binding: CodeVersionBinding; valid: boolean } | null;
  revoked: boolean;
};
/** Read-only approval classification. Execution separately verifies source and bundle bytes before using this. */
export function assertCodeVersionApprovalEvidence(
  code: Code,
  evidence: CodeVersionApprovalEvidence,
  policy: CodePolicy,
  membership: CodePolicyGroups,
  actualRows: readonly CodePolicyRow[] = [],
): void {
  const { version, manifest, decision } = evidence;
  if (manifest.hashes.source !== version.source_hash || manifest.hashes.bundle !== version.bundle_hash)
    throw new CodeVersionError("code_hash_mismatch", "Source or bundle hash does not match the immutable version.");
  if (manifest.policyRows.includes("ask_sends"))
    throw new CodeVersionError("code_sends_not_yet", "Unattended sending is available in Phase 3.");
  if (manifest.policyRows.some((row) => row.startsWith("ask_")))
    throw new CodeVersionError("code_unattended_forbidden", "In diesem Release läuft das nicht unbeaufsichtigt.");
  if (!evidence.submitted) throw new CodeVersionError("code_approval_required", "The version must be submitted first.");
  if (evidence.withdrawn) throw new CodeVersionError("code_approval_revoked", "This version was withdrawn.");
  if (evidence.revoked)
    throw new CodeVersionError("code_approval_revoked", "This version approval was permanently revoked. Submit a new version.");
  const rows = [...new Set([...manifest.policyRows, ...actualRows])].map((row) =>
    effective(row, code.owner, policy.definition, membership),
  );
  if (rows.some((row) => row.value === "never"))
    throw new CodeVersionError("code_policy_never", "The current Code policy forbids this version.");
  if (decision && (!decision.approved || !decision.valid))
    throw new CodeVersionError("code_approval_revoked", "This version approval is rejected or revoked.");
  if (
    decision &&
    (decision.binding.sourceHash !== version.source_hash ||
      decision.binding.bundleHash !== version.bundle_hash ||
      decision.binding.manifestHash !== approvalArgsDigest(version.manifest))
  )
    throw new CodeVersionError("code_hash_mismatch", "Approval evidence does not match this version.");
  if (rows.some((row) => row.value === "admin") && !decision?.approved)
    throw new CodeVersionError("code_approval_required", "Cloud-admin version approval is required.");
}
/** Trusted C9/C4 seam. Caller holds policy then Code locks (or one consistent read snapshot).
 * Revalidates immutable evidence, current policy/groups and device/epoch revocation; never creates grants.
 */
export async function requireCodeVersionApproval(
  code: Code,
  versionId: string,
  db: SQL,
  actualRows: readonly CodePolicyRow[] = [],
): Promise<{ policyRevision: number }> {
  const version = await versionSnapshot(code.id, versionId, db);
  const manifest = manifestFor(version);
  if (manifest.policyRows.includes("ask_sends"))
    throw new CodeVersionError("code_sends_not_yet", "Unattended sending is available in Phase 3.");
  if (manifest.policyRows.some((row) => row.startsWith("ask_")))
    throw new CodeVersionError("code_unattended_forbidden", "In diesem Release läuft das nicht unbeaufsichtigt.");
  const [submission] = await db<
    { withdrawn: boolean; revoked: boolean }[]
  >`SELECT EXISTS(SELECT 1 FROM code.version_withdrawals w WHERE w.version_id=s.version_id) AS withdrawn,
    EXISTS(SELECT 1 FROM code.version_revocations r WHERE r.version_id=s.version_id) AS revoked
    FROM code.version_submissions s WHERE s.version_id=${versionId}::uuid`;
  if (!submission) throw new CodeVersionError("code_approval_required", "The version must be submitted first.");
  if (submission.withdrawn) throw new CodeVersionError("code_approval_revoked", "This version was withdrawn.");
  if (submission.revoked)
    throw new CodeVersionError("code_approval_revoked", "This version approval was permanently revoked. Submit a new version.");
  const policy = await readCodePolicySnapshot(db);
  const membership = await readCodePolicyGroups(code.owner.kind === "person" ? code.owner.userId : version.created_by, db);
  const [decision] = await db<{ approved: boolean; binding: CodeVersionBinding; valid: boolean }[]>`
    SELECT d.approved,d.binding,(u.auth_epoch=d.auth_epoch AND (d.decided_device_id IS NULL OR EXISTS
      (SELECT 1 FROM auth.app_devices device WHERE device.id=d.decided_device_id AND device.user_id=d.decided_by AND device.revoked_at IS NULL))) AS valid
    FROM code.version_decisions d LEFT JOIN auth.users u ON u.id=d.decided_by WHERE d.version_id=${versionId}::uuid`;
  assertCodeVersionApprovalEvidence(
    code,
    { version, manifest, submitted: true, withdrawn: false, revoked: submission.revoked, decision: decision ?? null },
    policy,
    membership,
    actualRows,
  );
  for (const row of actualRows) {
    if (effective(row, code.owner, policy.definition, membership).value !== "admin") continue;
    const covered = await db`SELECT 1 FROM code.policy_coverage WHERE version_id=${versionId}::uuid AND row=${row}`;
    if (!covered.length) throw new CodeVersionError("code_approval_required", "The executed model needs AI approval for this version.");
  }
  return { policyRevision: policy.revision };
}
