import { sql } from "@k2b/cloud";
import { storedPersonChatAccessSql } from "@k2b/cloud/ai";
import { getCapabilityCatalogApp } from "@k2b/cloud/capabilities/server";
import {
  CAPABILITY_MAX_RESULT_BYTES,
  type CapabilityActionCallReview,
  CapabilityActionCallReviewSchema,
  capabilityActionPolicy,
  type NormalizedCapabilityCall,
} from "@k2b/cloud/contracts";
import { authorizedId, isAppSessionActor } from "@k2b/cloud/server";
import { audit, canRepairAppAccess } from "@k2b/cloud/services";
import { cancelResourceEventSubscriptions } from "@k2b/cloud/services/app-events";
import {
  type ApprovalDecisionActor,
  ApprovalDecisionConflictError,
  type ApprovalRequest,
  approvalArgsDigest,
  approvalDecisionChannel,
  approvalDecisionHints,
  approvalReviewDigest,
  approvals,
  codeVersionSoleAdminNotice,
  registerApprovalDecisionHandler,
} from "@k2b/cloud/services/approvals";
import type { SQL } from "bun";
import type { z } from "zod";
import { type CodeContext, CodeDataError, codePerson } from "./access";
import type { CodeActivationPreview } from "./activation-contracts";
import { codeAllowsTrigger } from "./admission";
import { createCodeCheckRequest, verifyCodeSubmission } from "./authoring-check";
import { CODE_INLINE_JSON_BYTES, type Code, type CodeVersion, CodeVersionSchema } from "./contracts";
import { requireCodeEventAccess } from "./event-access";
import { CODE_EVENT_CONSUMER, syncCodeEventSubscriptions } from "./event-subscriptions";
import { persistCodeOutput } from "./output";
import { type CodeResourceContext, codeEdit, codeRun, requireCodeEdit } from "./permissions";
import { readCodePolicyGroups, readCodePolicySnapshot, replaceCodePolicyCoverage, requireCodePolicyAdmin } from "./policy";
import { codeOperationPolicyRow } from "./policy-contracts";
import { effective } from "./policy-effective";
import { storeCodeVersionExplanation } from "./read-model/explanation";
import { readModelNames } from "./read-model/names";
import { canReadVersionWords } from "./read-model/present";
import { assertCodeReviewTurn, enqueueCodeReviewChat } from "./review-chat-state";
import {
  CODE_REVIEW_MAX_WAIT_MS,
  type CodeReviewDecision,
  CodeReviewDecisionSchema,
  type CodeSubmissionOrigin,
  CodeSubmissionOriginSchema,
  codeVersionChatAnchor,
} from "./review-contracts";
import { codeReviewEventPublisher } from "./review-events";
import { createRunnerCodeTestingHost } from "./runner-jobs";
import { validateCodeSecretBindings } from "./secrets";
import { codeSettings } from "./settings";
import { requireCodeSourcePermission } from "./source-access";
import {
  codeAuthor,
  codeBundleHash,
  codeSourceHash,
  codeTextChunk,
  findCode,
  lockCode,
  readCode,
  readCodeVersion,
  saveCodeVersion,
} from "./store";
import { testCode } from "./testing";
import { CodeVersionError, manifestFor, requireCodeVersionApproval, type Snapshot, versionSnapshot } from "./version-approval";
import {
  CodeCheckedVersionManifestSchema,
  type CodeVersionBinding,
  CodeVersionBindingSchema,
  type CodeVersionSubmission,
  codeVersionContracts,
} from "./version-contracts";

import { codeVersionDiff } from "./version-diff";
import { type CodeVersionEvidence, codeVersionEvidence, NO_TESTS_EVIDENCE, unavailableEvidence } from "./version-evidence";
import { codeVersionMessages } from "./version-messages";

export {
  assertCodeVersionApprovalEvidence,
  type CodeVersionApprovalEvidence,
  CodeVersionError,
  type CodeVersionErrorCode,
  requireCodeVersionApproval,
} from "./version-approval";

/** Code review binds immutable hashes, so it may wait two weeks; Action approvals remain one day. */
export const CODE_VERSION_APPROVAL_MAX_WAIT_MS = CODE_REVIEW_MAX_WAIT_MS;
/** Preserve the platform refusal so each client can explain the required next step. */
export class CodeVersionDecisionError extends Error {
  constructor(readonly code: "SELF_APPROVAL" | "REAUTHENTICATE" | "REJECT_ONLY" | "NOT_FOUND" | "BUSY" | "UNAVAILABLE") {
    super(`Version decision refused: ${code}.`);
  }
}
async function baseline(code: Code, db: SQL): Promise<Snapshot | null> {
  const [row] = await db<{ version_id: string }[]>`SELECT version_id FROM code.version_baselines WHERE code_id=${code.id}`;
  const id = row?.version_id ?? code.activeVersionId;
  return id ? versionSnapshot(code.id, id, db) : null;
}
function bindingFor(codeId: string, version: Snapshot, comparison: Snapshot | null): CodeVersionBinding {
  return {
    codeId,
    versionId: version.id,
    sourceHash: version.source_hash,
    bundleHash: version.bundle_hash,
    manifestHash: approvalArgsDigest(version.manifest),
    comparisonVersionId: comparison?.id ?? null,
    comparisonSourceHash: comparison?.source_hash ?? null,
    comparisonBundleHash: comparison?.bundle_hash ?? null,
  };
}
const sameBinding = (a: CodeVersionBinding, b: CodeVersionBinding) => approvalArgsDigest(a) === approvalArgsDigest(b);
const approvalCall = ({ codeId, ...input }: CodeVersionBinding): NormalizedCapabilityCall => ({
  capability: "core.code.version.approve",
  target: { type: "core.code", id: codeId },
  refs: {},
  input,
});
const messages = (context: Pick<CodeContext, "locale">) => codeVersionMessages.resolve(context.locale ? [context.locale] : []);
const codeReviewSlot = (code: Code) => ({
  kind: "object" as const,
  title:
    code.title
      .replace(/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/gu, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 200)
      .toWellFormed() || "—",
});
function reviewFor(
  code: Code,
  binding: CodeVersionBinding,
  version: Snapshot,
  comparison: Snapshot | null,
  context: Pick<CodeContext, "locale">,
): CapabilityActionCallReview {
  const { t, locale } = messages(context);
  return {
    locale,
    sentence: { action: t.action, running: t.running, done: t.done, confirm: t.confirm, decline: t.decline, rejected: t.declined },
    slots: { code: codeReviewSlot(code), version: { kind: "text", value: version.id } },
    ask: "changes_access",
    // Plain JSON is a passive complete snapshot, readable in every existing approval surface.
    // C22 additionally renders these same full rows through CodeDiff.
    view: {
      version: 1 as const,
      blocks: [
        {
          kind: "Text" as const,
          text:
            t.content +
            "\n\n" +
            JSON.stringify({
              binding,
              manifest: version.manifest,
              files: codeVersionDiff(comparison?.source_files ?? {}, version.source_files),
            }),
        },
      ],
    },
  };
}
async function validateOperationRows(
  manifest: z.infer<typeof CodeCheckedVersionManifestSchema>,
  context: CodeContext,
  ownerKind: Code["owner"]["kind"],
) {
  if (Buffer.byteLength(JSON.stringify(manifest)) > (await codeSettings.get("core.code.manifest_bytes")))
    throw new CodeDataError("BAD_INPUT", "Code manifest exceeds storage limits.");
  for (const appId of new Set(manifest.permissions.map((permission) => permission.operation.split(".")[0]!))) {
    context.signal?.throwIfAborted();
    const catalog = await getCapabilityCatalogApp(appId, context.locale, context.authority);
    if (!catalog.ok) throw new CodeVersionError("code_version_unavailable", "Operation catalog is unavailable. Retry submission.");
    if (!catalog.data) throw new CodeVersionError("code_manifest_invalid", "Operation catalog is unavailable.");
    for (const permission of manifest.permissions.filter((permission) => permission.operation.startsWith(`${appId}.`))) {
      const localId = permission.operation.slice(appId.length + 1);
      const query = catalog.data.manifest.queries.find((operation) => operation.localId === localId);
      const action = catalog.data.manifest.actions.find((operation) => operation.localId === localId);
      const operation = query ?? action;
      const properties = operation?.inputSchema.properties;
      // Match the SDK's FileRef contract: read streams and generic file writes are supported.
      const unsupportedStream =
        operation?.stream?.direction === "write" && !(properties && typeof properties === "object" && Object.hasOwn(properties, "file"));
      if (!operation || unsupportedStream || (action?.code === false && ownerKind !== "person"))
        throw new CodeVersionError("code_manifest_invalid", "Manifest operation is unavailable to Code.");
      const row = codeOperationPolicyRow(
        permission.operation,
        query ? "query" : "action",
        capabilityActionPolicy(catalog.data.manifest, localId),
      );
      if (row === "ask_sends") throw new CodeVersionError("code_sends_not_yet", "Unattended sending is available in Phase 3.");
      if (!manifest.policyRows.includes(row))
        throw new CodeVersionError("code_manifest_invalid", "Manifest classifications do not cover the current operation policy.");
    }
  }
}
function checkedSubmission(raw: z.input<typeof codeVersionContracts.submit.input>, context: CodeContext) {
  const input = codeVersionContracts.submit.input.parse(raw);
  codeAuthor(context);
  if (isAppSessionActor(context.authority.actor)) throw new CodeDataError("FORBIDDEN", "Phone sessions cannot submit Code authority.");
  if (
    input.manifest.hashes.source !== codeSourceHash(input.sourceFiles, input.manifest.entry) ||
    input.manifest.hashes.bundle !== codeBundleHash(input.bundle)
  )
    throw new CodeVersionError("code_hash_mismatch", "Checker hashes do not match the submitted source and bundle.");
  if (input.manifest.policyRows.includes("ask_sends"))
    throw new CodeVersionError("code_sends_not_yet", "Unattended sending is available in Phase 3.");
  if (input.manifest.policyRows.some((row) => row.startsWith("ask_")))
    throw new CodeVersionError("code_unattended_forbidden", "In diesem Release läuft das nicht unbeaufsichtigt.");
  if (!Object.hasOwn(input.sourceFiles, input.manifest.entry))
    throw new CodeVersionError("code_manifest_invalid", "Checker entry does not exist.");
  for (const permission of [...input.manifest.permissions, ...input.manifest.entrypoints]) {
    const source = input.sourceFiles[permission.file];
    if (!Object.hasOwn(input.sourceFiles, permission.file) || source === undefined || permission.line > source.split("\n").length)
      throw new CodeVersionError("code_manifest_invalid", "Permission source location does not exist.");
  }
  return input;
}
/** Read-only submission preview: exact proposed content, owning Code and current saved base. */
export async function reviewCodeVersionSubmission(
  raw: z.input<typeof codeVersionContracts.submit.input>,
  context: CodeResourceContext,
): Promise<CapabilityActionCallReview> {
  const { codeId: id, ...proposal } = raw;
  const codeId = authorizedId(await requireCodeEdit(id, context), codeEdit, "write");
  const input = checkedSubmission({ ...proposal, codeId }, context);
  const { code } = await readCode(codeId, context);
  await validateOperationRows(input.manifest, context, code.owner.kind);
  const comparison = input.baseVersionId ? await versionSnapshot(code.id, input.baseVersionId, sql) : null;
  const { t, locale } = messages(context);
  const review: CapabilityActionCallReview = {
    locale,
    slots: { code: codeReviewSlot(code) },
    sentence: { action: t.submitAction, running: t.submitRunning, done: t.submitDone, confirm: t.submitConfirm, decline: t.cancel },
    consequences: [{ text: t.submitEffect }],
    view: {
      version: 1 as const,
      blocks: [
        {
          kind: "Text" as const,
          text:
            t.content +
            "\n\n" +
            JSON.stringify({
              codeId: code.id,
              baseVersionId: input.baseVersionId,
              activeVersionId: code.activeVersionId,
              manifest: input.manifest,
              bundle: input.bundle,
              files: codeVersionDiff(comparison?.source_files ?? {}, input.sourceFiles, "replacement"),
            }),
        },
      ],
    },
  };
  if (!CapabilityActionCallReviewSchema.safeParse(review).success)
    throw new CodeDataError("BAD_INPUT", "The complete submission review exceeds the approval content budget.");
  return review;
}
/** Capability Actions end after 30 seconds; the rest of that stays for the transaction. */
const SUBMISSION_BUDGET_MS = 25_000;
/** Run the author's fixtures once for reviewers. Their result informs the decision; a failure never refuses the version. */
async function submissionEvidence(
  input: { codeId: string; sourceFiles: Record<string, string>; manifest: { entry: string }; tests?: Record<string, string> },
  context: CodeResourceContext,
  startedAt: number,
): Promise<CodeVersionEvidence> {
  if (!input.tests || !Object.keys(input.tests).length) return NO_TESTS_EVIDENCE;
  // Fixtures may never cost the submission itself: they get only what the required checks left of its budget.
  const remaining = SUBMISSION_BUDGET_MS - (performance.now() - startedAt);
  if (remaining <= 0) return unavailableEvidence("code_test_runner_unavailable");
  const budget = AbortSignal.timeout(remaining);
  const bounded: CodeResourceContext = { ...context, signal: context.signal ? AbortSignal.any([context.signal, budget]) : budget };
  try {
    const request = await createCodeCheckRequest(input.codeId, input.sourceFiles, input.manifest.entry, bounded);
    const manifest = CodeCheckedVersionManifestSchema.parse(input.manifest);
    const [deNames, enNames] = await Promise.all([
      readModelNames([manifest], { ...bounded, locale: "de" }),
      readModelNames([manifest], { ...bounded, locale: "en" }),
    ]);
    return codeVersionEvidence(
      await testCode({ code: request, tests: input.tests }, await createRunnerCodeTestingHost(bounded), bounded.signal),
      (id, locale) => (locale === "de" ? deNames : enNames).operation(id).title,
    );
  } catch (error) {
    if (context.signal?.aborted) throw error;
    return unavailableEvidence("code_test_runner_unavailable");
  }
}
/** Only a still-expired, undecided submission may start a fresh human-requested attempt. */
async function expiredSubmission(codeId: string, versionId: string, db: SQL) {
  const [submission] = await db<
    { origin: unknown; summary: string | null; created_by: string | null; expired: boolean; withdrawn: boolean; decided: boolean }[]
  >`
    SELECT s.origin,s.summary,v.created_by,(r.status='expired' OR (r.status='pending' AND r.expires_at<=now())) AS expired,
      EXISTS(SELECT 1 FROM code.version_withdrawals w WHERE w.version_id=v.id) AS withdrawn,
      EXISTS(SELECT 1 FROM code.version_decisions d WHERE d.version_id=v.id) AS decided
    FROM code.version_submissions s JOIN code.versions v ON v.id=s.version_id
      JOIN approvals.requests r ON r.id=s.approval_id AND r.kind='code_version'
    WHERE s.code_id=${codeId} AND s.version_id=${versionId}::uuid`;
  if (!submission?.expired || submission.withdrawn || submission.decided)
    throw new CodeDataError("CONFLICT", "Only an expired, undecided version can be requested again.");
  return submission;
}

/** Reuse the checked immutable project as a new version and approval reference; never extend an old approval. */
export async function requestCodeVersionApprovalAgain(input: { codeId: string; versionId: string }, context: CodeResourceContext) {
  const person = codePerson(context, true);
  await requireCodeEdit(input.codeId, context);
  const { code } = await readCode(input.codeId, context);
  const submission = await expiredSubmission(code.id, input.versionId, sql);
  const snapshot = await versionSnapshot(code.id, input.versionId, sql);
  const origin = CodeSubmissionOriginSchema.parse(submission.origin);
  // The review comes back into this chat, and a turn can start there after it.
  const [chat] =
    origin.kind === "ai_chat" && submission.created_by === person.id
      ? await sql`SELECT chat.id FROM ai.conversations chat WHERE chat.id=${origin.conversationId}::uuid
          AND ${storedPersonChatAccessSql(person.id, { atLeast: "use", alias: "chat" })}`
      : [];
  const submitted = await submitCodeVersion(
    {
      codeId: code.id,
      sourceFiles: snapshot.source_files,
      bundle: snapshot.bundle,
      manifest: CodeCheckedVersionManifestSchema.parse(snapshot.manifest),
      baseVersionId: input.versionId,
      ...(submission.summary ? { summary: submission.summary } : {}),
    },
    {
      ...context,
      submissionOrigin:
        chat && origin.kind === "ai_chat" ? { ...origin, cardAnchor: codeVersionChatAnchor(input.versionId, origin) } : { kind: "cli" },
    },
    { retryExpired: true },
  );
  // The new version keeps the stored summary; this caller did not write it, so it reads it as any reader would.
  if (submitted.summary === null || submitted.summary === undefined) return submitted;
  const readable = await readableSummaries(
    code,
    [{ version_id: submitted.version.id, summary: submitted.summary, summary_manifest: snapshot.manifest }],
    context,
  );
  return readable.size > 0 ? submitted : { ...submitted, summary: null };
}

/** Submit the exact checked source and bundle atomically. Pending approval never changes the running version. */
export async function submitCodeVersion(
  raw: z.input<typeof codeVersionContracts.submit.input>,
  context: CodeResourceContext,
  options?: { retryExpired: true },
): Promise<CodeVersionSubmission> {
  const { codeId: id, ...proposal } = raw;
  const codeId = authorizedId(await requireCodeEdit(id, context), codeEdit, "write");
  const startedAt = performance.now();
  const input = checkedSubmission({ ...proposal, codeId }, context);
  const author = codePerson(context, true);
  const { code: authorizedCode } = await readCode(input.codeId, context);
  await validateOperationRows(input.manifest, context, authorizedCode.owner.kind);
  const notices = await verifyCodeSubmission(input, context);
  const evidence: CodeVersionEvidence = {
    ...(await submissionEvidence(input, context, startedAt)),
    notices: (notices ?? []).map(({ code, message, file, line, column }) => ({ code, message, file, line, column })),
    ...(input.manifest.database ? { database: true } : {}),
  };
  const submitted = await sql.begin(async (tx) => {
    // Match C5's request-before-policy-before-Code order. Never wait on a request while holding Code.
    const superseded = await tx<{ id: string }[]>`SELECT r.id FROM approvals.requests r
      JOIN code.version_submissions s ON s.approval_id=r.id
      WHERE s.code_id=${input.codeId} AND r.kind='code_version' AND r.status='pending'
      ORDER BY r.id FOR UPDATE OF r`;
    await tx`SELECT singleton FROM code.policy WHERE singleton FOR SHARE`;
    const code = await lockCode(input.codeId, tx);
    await assertCodeReviewTurn(code.id, context, tx);
    if (options?.retryExpired) {
      if (!input.baseVersionId) throw new CodeDataError("BAD_INPUT", "A retry requires its expired version.");
      await expiredSubmission(code.id, input.baseVersionId, tx);
    }
    const [latest] = await tx<{ id: string }[]>`SELECT id FROM code.versions WHERE code_id=${code.id} ORDER BY number DESC LIMIT 1`;
    if ((latest?.id ?? null) !== input.baseVersionId) {
      const before = input.baseVersionId ? await versionSnapshot(code.id, input.baseVersionId, tx) : null;
      const after = latest ? await versionSnapshot(code.id, latest.id, tx) : null;
      throw new CodeVersionError("code_version_conflict", messages(context).t.conflict, {
        latestVersionId: latest?.id ?? null,
        files: codeVersionDiff(before?.source_files ?? {}, after?.source_files ?? {}),
        diffRead: {
          query: "core.code.version.diff.read",
          input: { codeId: code.id, versionId: latest?.id ?? null, comparisonVersionId: input.baseVersionId },
        },
      });
    }
    await approvals.cancel(
      superseded.map((row) => row.id),
      tx,
    );
    await validateCodeSecretBindings(code.id, input.manifest.secrets ?? [], tx);
    const version = await saveCodeVersion(codeId, { ...input, entry: input.manifest.entry }, author.id, tx);
    const snapshot = await versionSnapshot(code.id, version.id, tx);
    const comparison = await baseline(code, tx);
    const binding = bindingFor(code.id, snapshot, comparison);
    const policy = await readCodePolicySnapshot(tx);
    const groups = await readCodePolicyGroups(code.owner.kind === "person" ? code.owner.userId : author.id, tx);
    const rows = input.manifest.policyRows.map((row) => effective(row, code.owner, policy.definition, groups));
    if (rows.some((row) => row.value === "never"))
      throw new CodeVersionError("code_policy_never", "The current Code policy forbids this version.");
    let approvalId: string | null = null;
    let reviewDigest: string | null = null;
    if (rows.some((row) => row.value === "admin")) {
      const review = reviewFor(code, binding, snapshot, comparison, context);
      if (!CapabilityActionCallReviewSchema.safeParse(review).success)
        throw new CodeDataError("BAD_INPUT", "The complete version review exceeds the approval content budget.");
      const asked = await approvals.request(
        {
          kind: "code_version",
          appId: "core",
          action: "code.version.approve",
          requester: {
            kind: "code_version",
            ref: version.id,
            appId: "core",
            title: code.title,
            href: `/admin/code?sec=approvals&id=${version.id}`,
          },
          authorUserId: author.id,
          approverRole: "admin",
          sentence: review.sentence.action,
          input: approvalCall(binding),
          review,
          expiresInMs: CODE_VERSION_APPROVAL_MAX_WAIT_MS,
        },
        tx,
      );
      if (!asked.ok) throw new CodeDataError("CONFLICT", "Version approval request already exists.");
      approvalId = asked.id;
      reviewDigest = approvalReviewDigest(review);
    }
    await tx`INSERT INTO code.version_submissions(version_id,code_id,binding,approval_id,review_digest,evidence,origin,locale,summary)
      VALUES(${version.id}::uuid,${code.id},${JSON.stringify(binding)}::text::jsonb,${approvalId}::uuid,${reviewDigest},${JSON.stringify(evidence)}::text::jsonb,${JSON.stringify(CodeSubmissionOriginSchema.parse(context.submissionOrigin ?? { kind: "cli" }))}::text::jsonb,${context.locale ?? "en"},${input.summary ?? null})`;
    if (context.reviewTurn)
      await tx`UPDATE code.review_chat_work SET state='submitted',submitted_version_id=${version.id}::uuid,updated_at=now()
        WHERE version_id=${context.reviewTurn.versionId}::uuid AND turn_id=${context.reviewTurn.turnId}::uuid`;
    if (approvalId)
      await tx`INSERT INTO code.review_notification_outbox(version_id,kind) VALUES(${version.id}::uuid,'submitted') ON CONFLICT DO NOTHING`;
    await audit.record(
      {
        action: "core.code.version.submitted",
        outcome: "allowed",
        actor: { userId: author.id },
        target: { type: "code", id: code.id },
        requestId: context.requestId,
        metadata: { ...binding, approvalId, policyRevision: policy.revision },
      },
      tx,
    );
    return {
      version,
      binding,
      approvalId,
      status: approvalId ? ("pending" as const) : ("submitted" as const),
      decision: null,
      origin: CodeSubmissionOriginSchema.parse(context.submissionOrigin ?? { kind: "cli" }),
      summary: input.summary ?? null,
    };
  });
  // The immutable version is already committed; missing model text never invalidates a submission.
  try {
    await storeCodeVersionExplanation(submitted.version.id, {
      ...context,
      signal: AbortSignal.any([
        ...(context.signal ? [context.signal] : []),
        AbortSignal.timeout(Math.max(1, SUBMISSION_BUDGET_MS - (performance.now() - startedAt))),
      ]),
    });
  } catch {
    /* The section remains absent when generation is unavailable. */
  }
  return submitted;
}
/** Compare against the last approved or successfully activated version, including every row of every file. */
export async function diffCodeVersion(input: z.infer<typeof codeVersionContracts.diff.input>, context: CodeResourceContext) {
  const codeId = authorizedId(await requireCodeSourcePermission(input.codeId, context), codeEdit, "read");
  await readCode(codeId, context);
  return sql.begin(async (tx) => {
    await tx`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY`;
    const code = await findCode(codeId, tx);
    if (!code) throw new CodeDataError("NOT_FOUND", "Code not found.");
    const version = await versionSnapshot(code.id, input.versionId, tx);
    const manifest = manifestFor(version);
    const [submission] = await tx<{ binding: CodeVersionBinding; decided: boolean }[]>`
      SELECT s.binding,EXISTS(SELECT 1 FROM code.version_decisions d WHERE d.version_id=s.version_id) AS decided
      FROM code.version_submissions s WHERE s.version_id=${version.id}::uuid`;
    const comparison = submission?.decided
      ? submission.binding.comparisonVersionId
        ? await versionSnapshot(code.id, submission.binding.comparisonVersionId, tx)
        : null
      : await baseline(code, tx);
    const binding = bindingFor(code.id, version, comparison);
    return {
      binding,
      staleComparison: !submission || !sameBinding(binding, submission.binding),
      files: codeVersionDiff(comparison?.source_files ?? {}, version.source_files),
      secrets: manifest.secrets ?? [],
      permissions: manifest.permissions,
      policyRows: manifest.policyRows,
    };
  });
}
/** Bounded, deterministic UTF-16 chunks of the complete CodeDiffFile[] JSON, including every row.
 * Assemble all chunks before rendering. Changed files use full replacement rows so immutable inputs always yield identical chunks.
 */
export async function readCodeVersionDiff(input: z.infer<typeof codeVersionContracts.diffRead.input>, context: CodeResourceContext) {
  const codeId = authorizedId(await requireCodeSourcePermission(input.codeId, context), codeEdit, "read");
  await readCode(codeId, context);
  return sql.begin(async (tx) => {
    await tx`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY`;
    const version = await versionSnapshot(codeId, input.versionId, tx);
    const comparison = input.comparisonVersionId ? await versionSnapshot(codeId, input.comparisonVersionId, tx) : null;
    return {
      content: codeTextChunk(
        JSON.stringify(codeVersionDiff(comparison?.source_files ?? {}, version.source_files, "replacement")),
        input.offset,
        input.length,
      ),
    };
  });
}
async function submissionFor(
  codeId: string,
  versionId: string,
  context: CodeResourceContext,
  db: SQL = sql,
): Promise<CodeVersionSubmission> {
  const { version } = await readCodeVersion({ codeId, versionId, offset: 0, length: 1 }, context);
  const [row] = await db<SubmissionRow[]>`
    SELECT s.*,(SELECT v.manifest FROM code.versions v WHERE v.id=s.version_id AND s.summary IS NOT NULL) AS summary_manifest,EXISTS(SELECT 1 FROM code.version_withdrawals w WHERE w.version_id=s.version_id) AS withdrawn,
      EXISTS(SELECT 1 FROM code.version_revocations rev WHERE rev.version_id=s.version_id) AS revoked,r.status,(r.expires_at>statement_timestamp()) AS unexpired,d.approved,d.outcome,d.comment,d.sole_admin,d.decided_by,d.decided_at FROM code.version_submissions s
      LEFT JOIN approvals.requests r ON r.id=s.approval_id LEFT JOIN code.version_decisions d ON d.version_id=s.version_id
      WHERE s.code_id=${codeId} AND s.version_id=${versionId}::uuid`;
  if (!row) throw new CodeDataError("NOT_FOUND", "Code submission not found.");
  const readable = row.summary !== null && (await readableSummaries((await readCode(codeId, context)).code, [row], context)).size > 0;
  return submissionReceipt(version, row, context, readable);
}
/**
 * The versions whose author's summary this reader may read: the same readers as the version's explanation
 * (canReadVersionWords), as a summary may name the same places. The others show no summary. Names are read only for
 * versions that have one.
 */
async function readableSummaries(
  code: Code,
  rows: readonly Pick<SubmissionRow, "version_id" | "summary" | "summary_manifest">[],
  context: CodeContext,
): Promise<Set<string>> {
  const summarized = rows.flatMap((row) => {
    const manifest = row.summary ? CodeCheckedVersionManifestSchema.safeParse(row.summary_manifest) : null;
    return manifest?.success ? [{ id: row.version_id, manifest: manifest.data }] : [];
  });
  if (!summarized.length) return new Set();
  const names = await readModelNames(
    summarized.map((row) => row.manifest),
    context,
  );
  const { accessSubject } = context.authority;
  const reader = {
    personal: code.owner.kind === "person",
    viewerIsOwner: code.owner.kind === "person" && accessSubject.type === "user" && accessSubject.userId === code.owner.userId,
  };
  return new Set(summarized.filter((row) => canReadVersionWords(row.manifest, names, reader)).map((row) => row.id));
}
type SubmissionRow = {
  version_id: string;
  binding: CodeVersionBinding;
  withdrawn: boolean;
  revoked: boolean;
  origin: CodeSubmissionOrigin;
  summary: string | null;
  /** The version's manifest, read only when it has a summary, to check who may read that summary. */
  summary_manifest: unknown;
  approval_id: string | null;
  status: string | null;
  unexpired: boolean | null;
  approved: boolean | null;
  outcome: CodeReviewDecision["outcome"] | null;
  comment: string | null;
  sole_admin: boolean | null;
  decided_by: string | null;
  decided_at: Date | null;
};
function submissionReceipt(
  version: CodeVersion,
  row: SubmissionRow,
  context: CodeContext,
  summaryReadable: boolean,
): CodeVersionSubmission {
  const { t } = messages(context);
  return {
    version,
    binding: CodeVersionBindingSchema.parse(row.binding),
    approvalId: row.approval_id,
    origin: row.origin,
    summary: summaryReadable ? row.summary : null,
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
              : row.status === "pending" && row.unexpired
                ? "pending"
                : row.status === "cancelled"
                  ? "superseded"
                  : "expired",
    decision: row.decided_at
      ? {
          approved: row.approved === true,
          outcome: row.outcome ?? (row.approved ? "approved" : "rejected"),
          comment: row.comment,
          soleAdmin: row.sole_admin === true,
          decidedBy: row.decided_by,
          decidedAt: row.decided_at.toISOString(),
          label: row.sole_admin
            ? t.soleAdmin
            : row.approved
              ? t.approved
              : row.outcome === "changes_requested"
                ? t.changesRequested
                : t.rejected,
        }
      : null,
  };
}
/** Bounded version history with durable decision receipts, including the sole-admin label. */
export async function listCodeVersions(input: z.infer<typeof codeVersionContracts.list.input>, context: CodeResourceContext) {
  const { code } = await readCode(input.codeId, context);
  // When each listed version last ran: its latest switch-on, until the next switch-on of the Code (always another
  // version, as it is the version's latest). One pass over the Code's switch-ons, not one per listed version.
  const rows = await sql<(SubmissionRow & { version: unknown; number: number; active_from: Date | null; active_until: Date | null })[]>`
    SELECT v.number,s.*,CASE WHEN s.summary IS NOT NULL THEN v.manifest END AS summary_manifest,ran.active_from,ran.active_until,EXISTS(SELECT 1 FROM code.version_withdrawals w WHERE w.version_id=s.version_id) AS withdrawn,
      EXISTS(SELECT 1 FROM code.version_revocations rev WHERE rev.version_id=s.version_id) AS revoked,r.status,(r.expires_at>statement_timestamp()) AS unexpired,d.approved,d.outcome,d.comment,d.sole_admin,d.decided_by,d.decided_at,
      jsonb_build_object('id',v.id,'codeId',v.code_id,'number',v.number,
        'files',ARRAY(SELECT path FROM jsonb_object_keys(v.source_files) path ORDER BY path COLLATE "C"),
        'sourceHash',v.source_hash,'bundleHash',v.bundle_hash,'sourceBytes',v.source_bytes,'bundleBytes',v.bundle_bytes,
        'manifestAvailable',v.manifest IS NOT NULL,'createdBy',v.created_by,'createdAt',to_char(v.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) AS version
    FROM code.versions v JOIN code.version_submissions s ON s.version_id=v.id
      LEFT JOIN approvals.requests r ON r.id=s.approval_id LEFT JOIN code.version_decisions d ON d.version_id=v.id
      LEFT JOIN (SELECT DISTINCT ON (on_.version_id) on_.version_id,on_.updated_at AS active_from,on_.next_at AS active_until
        FROM (SELECT a.version_id,a.updated_at,lead(a.updated_at) OVER (ORDER BY a.updated_at,a.id) AS next_at
          FROM code.activations a WHERE a.code_id=${input.codeId} AND a.state='active') on_
        ORDER BY on_.version_id,on_.updated_at DESC) ran ON ran.version_id=v.id
    WHERE v.code_id=${input.codeId} AND (${input.before ?? null}::int IS NULL OR v.number<${input.before ?? null})
    ORDER BY v.number DESC LIMIT ${input.limit + 1}`;
  const items: CodeVersionSubmission[] = [];
  const readable = await readableSummaries(code, rows.slice(0, input.limit), context);
  for (const row of rows.slice(0, input.limit)) {
    const version = CodeVersionSchema.parse(row.version);
    version.files.sort();
    const item = {
      ...submissionReceipt(version, row, context, readable.has(row.version_id)),
      active: row.active_from ? { from: row.active_from.toISOString(), until: row.active_until?.toISOString() ?? null } : null,
    };
    // Reserve the existing inline-content budget for the capability envelope and cursors.
    if (Buffer.byteLength(JSON.stringify([...items, item])) > CAPABILITY_MAX_RESULT_BYTES - CODE_INLINE_JSON_BYTES) {
      if (!items.length) throw new CodeDataError("BAD_INPUT", "Version metadata exceeds the response budget.");
      break;
    }
    items.push(item);
  }
  return { items, nextBefore: rows.length > items.length ? items.at(-1)!.version.number : null };
}

/** C5 invokes this only for its winning decision. Both domain evidence and audit commit with the platform request. */
export async function applyCodeVersionDecision(
  tx: SQL,
  request: ApprovalRequest,
  actor: ApprovalDecisionActor,
  detail?: unknown,
): Promise<void> {
  const parsedDecision = CodeReviewDecisionSchema.safeParse(detail ?? { outcome: request.status === "approved" ? "approved" : "rejected" });
  if (!parsedDecision.success)
    throw new ApprovalDecisionConflictError(
      "code_review_message_required",
      "Write a message when rejecting or requesting changes on the Code review page.",
    );
  const decision = parsedDecision.data;
  if ((decision.outcome === "approved") !== (request.status === "approved"))
    throw new CodeDataError("BAD_INPUT", "Decision detail disagrees with the platform outcome.");
  const [submission] = await tx<
    { code_id: string; version_id: string; binding: CodeVersionBinding; review_digest: string | null }[]
  >`SELECT * FROM code.version_submissions WHERE approval_id=${request.id}::uuid`;
  if (!submission) throw new CodeVersionError("code_version_unavailable", "Code submission is no longer available.");
  await tx`SELECT singleton FROM code.policy WHERE singleton FOR SHARE`;
  await tx`SELECT id FROM code.codes WHERE id=${submission.code_id} FOR UPDATE`;
  const code = await findCode(submission.code_id, tx);
  if (!code || code.state === "deleting") throw new CodeVersionError("code_version_unavailable", "Code is no longer available.");
  const version = await versionSnapshot(code.id, submission.version_id, tx);
  const manifest = manifestFor(version);
  const [latest] = await tx<{ id: string }[]>`SELECT id FROM code.versions WHERE code_id=${code.id} ORDER BY number DESC LIMIT 1`;
  if (latest?.id !== version.id) throw new CodeVersionError("code_version_stale", "A newer version must be reviewed.");
  const comparison = await baseline(code, tx);
  const binding = bindingFor(code.id, version, comparison);
  if (
    binding.sourceHash !== submission.binding.sourceHash ||
    binding.bundleHash !== submission.binding.bundleHash ||
    binding.manifestHash !== submission.binding.manifestHash
  )
    throw new CodeVersionError("code_hash_mismatch", "Approval hashes do not match the immutable version.");
  if (!sameBinding(binding, submission.binding) || request.argsDigest !== approvalArgsDigest(approvalCall(binding)))
    throw new CodeVersionError("code_comparison_stale", "The comparison changed. Submit and review a new version.");
  if (
    !request.details ||
    request.reviewDigest !== submission.review_digest ||
    approvalReviewDigest(request.details) !== submission.review_digest
  )
    throw new CodeVersionError("code_comparison_stale", "The reviewed version snapshot changed.");
  if (!request.decidedByUserId || !request.approverAuthEpoch) throw new CodeDataError("FORBIDDEN", "Decision evidence is missing.");
  await tx`INSERT INTO code.version_decisions(version_id,binding,approved,outcome,comment,sole_admin,decided_by,decided_via,decided_device_id,auth_epoch)
    VALUES(${version.id}::uuid,${JSON.stringify(binding)}::text::jsonb,${request.status === "approved"},${decision.outcome},${decision.comment ?? null},${request.soleAdmin},${request.decidedByUserId}::uuid,${request.decidedVia},${request.decidedDeviceId}::uuid,${request.approverAuthEpoch}::bigint)`;
  const [number] = await tx<{ number: number }[]>`SELECT number FROM code.versions WHERE id=${version.id}::uuid`;
  await codeReviewEventPublisher.publish(tx, "code.version.decided", {
    subject: code.id,
    place: code.id,
    data: { codeId: code.id, versionId: version.id, number: number!.number, outcome: decision.outcome },
  });
  await tx`INSERT INTO code.review_notification_outbox(version_id,kind) VALUES(${version.id}::uuid,'decided') ON CONFLICT DO NOTHING`;
  await enqueueCodeReviewChat(version.id, "decision", tx);
  await replaceCodePolicyCoverage(version.id, request.status === "approved" ? manifest.policyRows : [], tx);
  if (request.status === "approved") await recordCodeVersionBaseline(code.id, version.id, tx);
  await audit.record(
    {
      action: `core.code.version.${decision.outcome}`,
      outcome: "allowed",
      actor: { userId: actor.userId },
      target: { type: "code", id: code.id },
      reason: request.soleAdmin ? "self_approved_sole_admin" : null,
      metadata: {
        ...binding,
        event: `version.${decision.outcome}`,
        approvalId: request.id,
        sole_admin: request.soleAdmin,
        soleAdmin: request.soleAdmin,
        decidedVia: request.decidedVia,
      },
    },
    tx,
  );
}
/** Install once per Core replica during lifecycle start; dispose at stop. Decisions fail closed without this owner. */
export const startCodeVersionApprovals = () => registerApprovalDecisionHandler("code_version", applyCodeVersionDecision);

async function revocableCodeVersion(input: z.infer<typeof codeVersionContracts.revoke.input>, context: CodeContext, db: SQL) {
  const person = requireCodePolicyAdmin(context, true);
  const code = await findCode(input.codeId, db);
  if (!code || code.state === "deleting") throw new CodeDataError("NOT_FOUND", "Code not found.");
  await versionSnapshot(code.id, input.versionId, db);
  const [decision] = await db<
    {
      binding: CodeVersionBinding;
      approved: boolean;
      approval_id: string | null;
      number: number;
      revoked: boolean;
    }[]
  >`SELECT d.binding,d.approved,s.approval_id,v.number,
      EXISTS(SELECT 1 FROM code.version_revocations r WHERE r.version_id=d.version_id) AS revoked
    FROM code.version_decisions d JOIN code.version_submissions s ON s.version_id=d.version_id
    JOIN code.versions v ON v.id=d.version_id WHERE v.code_id=${code.id} AND v.id=${input.versionId}::uuid`;
  if (!decision?.approved)
    throw new CodeDataError(
      "CONFLICT",
      "Only a version explicitly approved by an administrator can be revoked. Versions approved automatically by policy cannot be revoked.",
    );
  return { person, code, decision };
}

/** Revocation is permanent for this immutable version; pausing alone retains its approval. */
export async function reviewCodeVersionRevocation(
  raw: z.infer<typeof codeVersionContracts.revoke.input>,
  context: CodeContext,
): Promise<CapabilityActionCallReview> {
  const input = codeVersionContracts.revoke.input.parse(raw);
  return sql.begin(async (tx) => {
    await tx`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY`;
    const { code, decision } = await revocableCodeVersion(input, context, tx);
    const { t, locale } = messages(context);
    return {
      locale,
      slots: { code: codeReviewSlot(code), version: { kind: "text", value: String(decision.number) } },
      sentence: { action: t.revokeAction, running: t.revokeRunning, done: t.revokeDone, confirm: t.revokeConfirm, decline: t.cancel },
      ask: "changes_access",
      consequences: [{ text: t.revokeEffect }, { text: t.revokeFinal }],
      view: {
        version: 1,
        blocks: [
          {
            kind: "Detail",
            title: code.title,
            items: [
              { label: t.revokeVersionLabel, value: String(decision.number) },
              { label: t.revokeUsageLabel, value: code.activeVersionId === input.versionId ? t.revokeActive : t.revokeInactive },
              { label: t.revokeApprovalLabel, value: decision.revoked ? t.revokeAlreadyRevoked : t.revokeApproved },
            ],
          },
        ],
      },
    };
  });
}

/** Share the policy → Code → mandate → run lock order with activation and runner fencing. */
export async function revokeCodeVersion(raw: z.infer<typeof codeVersionContracts.revoke.input>, context: CodeContext) {
  const input = codeVersionContracts.revoke.input.parse(raw);
  requireCodePolicyAdmin(context, true);
  return sql.begin(async (tx) => {
    await tx`SELECT singleton FROM code.policy WHERE singleton FOR SHARE`;
    await tx`SELECT id FROM code.codes WHERE id=${input.codeId} FOR UPDATE`;
    const { person, code, decision } = await revocableCodeVersion(input, context, tx);
    // Repeating a completed revoke must not pause a replacement that was subsequently activated.
    if (decision.revoked) return { state: code.state, versionId: input.versionId };
    await tx`INSERT INTO code.version_revocations(version_id,revoked_by) VALUES(${input.versionId}::uuid,${person.id}::uuid)`;
    await replaceCodePolicyCoverage(input.versionId, [], tx);
    const active = code.activeVersionId === input.versionId;
    if (active) {
      await cancelResourceEventSubscriptions(tx, CODE_EVENT_CONSUMER, code.id);
      await tx`UPDATE code.codes SET state='paused',pause_reason='revoked',pause_rows='{}',pause_policy_revision=NULL WHERE id=${code.id}`;
    }
    await tx`UPDATE code.activations SET cancel_requested=TRUE,state='rolling_back',
      failure=${JSON.stringify({ target: null, code: "cancelled", reason: "Activation cancelled because this version's approval was revoked." })}::text::jsonb,updated_at=now()
      WHERE code_id=${code.id} AND version_id=${input.versionId}::uuid AND state NOT IN ('active','failed','cancelled','rolling_back')`;
    await tx`UPDATE auth.mandates SET state='revoked',revision=revision+1,updated_at=now(),revoked_at=now(),
      revoked_by_user_id=${person.id}::uuid,revoked_by_app_id='core',revoke_reason='Code version approval revoked'
      WHERE owner_app_id IN ('core','runner') AND workload_type='code.version' AND workload_id=${input.versionId} AND state<>'revoked'`;
    const stopped = await tx<{ id: string; generation: number }[]>`UPDATE code.runs
      SET state='cancelled',outcome='code_approval_revoked',generation=generation+1,lease_expires_at=NULL,ended_at=clock_timestamp()
      WHERE code_id=${code.id} AND version_id=${input.versionId}::uuid AND state IN ('queued','running') RETURNING id,generation-1 AS generation`;
    for (const run of stopped) await persistCodeOutput(run.id, tx, run.generation);
    await tx`UPDATE code.jobs SET state='cancelled',generation=generation+1,input=NULL,lease_key_hash=NULL,lease_expires_at=NULL
      WHERE version_id=${input.versionId}::uuid AND state IN ('queued','running')`;
    await audit.record(
      {
        action: "core.code.version.revoked",
        outcome: "allowed",
        actor: { userId: person.id },
        target: { type: "code", id: code.id },
        requestId: context.requestId,
        metadata: { ...decision.binding, event: "version.revoked", approvalId: decision.approval_id },
      },
      tx,
    );
    await codeReviewEventPublisher.publish(tx, "code.version.revoked", {
      subject: code.id,
      place: code.id,
      data: { codeId: code.id, versionId: input.versionId, number: decision.number },
    });
    return { state: active ? ("paused" as const) : code.state, versionId: input.versionId };
  });
}

/** Withdrawal and decision acquire request then Code, like superseding submission. Neither can overtake the other. */
export async function withdrawCodeVersion(input: { codeId: string; versionId: string }, context: CodeResourceContext) {
  const person = codePerson(context, true);
  await requireCodeEdit(input.codeId, context);
  await readCode(input.codeId, context);
  const approvalId = await sql.begin(async (tx) => {
    const [request] = await tx<{ id: string; status: string; unexpired: boolean }[]>`SELECT r.id,r.status,(r.expires_at>now()) AS unexpired
      FROM code.version_submissions s JOIN approvals.requests r ON r.id=s.approval_id
      WHERE s.code_id=${input.codeId} AND s.version_id=${input.versionId}::uuid FOR UPDATE OF r`;
    await lockCode(input.codeId, tx);
    if (!request || request.status !== "pending" || !request.unexpired)
      throw new CodeDataError("CONFLICT", "Only a pending review can be withdrawn.");
    await tx`INSERT INTO code.version_withdrawals(version_id,withdrawn_by) VALUES(${input.versionId}::uuid,${person.id}::uuid)`;
    await approvals.cancel([request.id], tx);
    await audit.record(
      {
        action: "core.code.version.withdrawn",
        outcome: "allowed",
        actor: { userId: person.id },
        target: { type: "code", id: input.codeId },
        requestId: context.requestId,
        metadata: { versionId: input.versionId, approvalId: request.id },
      },
      tx,
    );
    return request.id;
  });
  approvalDecisionHints.publish(approvalId);
  return submissionFor(input.codeId, input.versionId, context);
}

/** Direct CLI/admin decision uses the same C5 policy and transactional handler as shared approval cards and devices. */
export async function decideCodeVersion(
  raw: CodeVersionBinding,
  rawDecision: CodeReviewDecision,
  context: CodeResourceContext,
  requireNewDecision = false,
): Promise<CodeVersionSubmission> {
  const decision = CodeReviewDecisionSchema.parse(rawDecision);
  const input = CodeVersionBindingSchema.parse(raw);
  const person = requireCodePolicyAdmin(context, true);
  const submission = await submissionFor(input.codeId, input.versionId, context);
  if (
    input.sourceHash !== submission.binding.sourceHash ||
    input.bundleHash !== submission.binding.bundleHash ||
    input.manifestHash !== submission.binding.manifestHash
  )
    throw new CodeVersionError("code_hash_mismatch", "Decision hashes differ from the submitted version.");
  if (!sameBinding(input, submission.binding))
    throw new CodeVersionError("code_comparison_stale", "Decision comparison differs from the submitted version.");
  if (!submission.approvalId) throw new CodeDataError("CONFLICT", "This version does not have an approval request.");
  const result = await approvals.decide(
    submission.approvalId,
    {
      approved: decision.outcome === "approved",
      detail: { outcome: decision.outcome, ...(decision.comment ? { comment: decision.comment } : {}) },
    },
    {
      userId: person.id,
      via: approvalDecisionChannel({ credentialKind: context.authority.credentialKind, actor: context.authority.actor }),
      authority: context.authority,
    },
  );
  // An idempotent approval read must never trigger a second side effect from a stale review.
  if (requireNewDecision && (result.ok ? result.replay : result.code === "ALREADY_DECIDED"))
    throw new CodeDataError("CONFLICT", "The version was already decided.");
  if (!result.ok && result.code !== "ALREADY_DECIDED") {
    switch (result.code) {
      case "SELF_APPROVAL":
      case "REAUTHENTICATE":
      case "REJECT_ONLY":
      case "NOT_FOUND":
      case "BUSY":
      case "UNAVAILABLE":
        throw new CodeVersionDecisionError(result.code);
    }
    throw new CodeDataError("CONFLICT", `Version decision refused: ${result.code}.`);
  }
  const receipt = await submissionFor(input.codeId, input.versionId, context);
  if (!receipt.decision) throw new CodeDataError("CONFLICT", `Version review is ${receipt.status}.`);
  if (receipt.decision.outcome !== decision.outcome) {
    const [user] = await sql<
      { name: string }[]
    >`SELECT COALESCE(NULLIF(display_name,''),uid) AS name FROM auth.users WHERE id=${receipt.decision?.decidedBy ?? null}::uuid`;
    const { t } = messages(context);
    throw new CodeDataError("CONFLICT", t.alreadyDecided({ name: user?.name ?? t.admin, outcome: receipt.decision.outcome }));
  }
  return receipt;
}
/** C9 calls only after a successful activation, in its Code-locked transaction. Approval uses it too.
 * This records the comparison baseline only; it grants no access, mandate or activation authority.
 */
export async function recordCodeVersionBaseline(codeId: string, versionId: string, tx: SQL): Promise<void> {
  await tx`INSERT INTO code.version_baselines(code_id,version_id) VALUES(${codeId},${versionId}::uuid)
    ON CONFLICT(code_id) DO UPDATE SET version_id=excluded.version_id`;
}
/** Reuse the already loaded approval ID; only admins need the canonical self-approval hint. */
export async function pendingCodeVersionReadiness(
  approvalId: string | null,
  db: SQL,
  context: CodeContext,
): Promise<CodeActivationPreview["readiness"]> {
  const person = codePerson(context, true);
  if (!person.roles.includes("admin")) return { state: "approval_pending" };
  const request = approvalId ? await approvals.get(approvalId, db, true) : null;
  const selfApproval = Boolean(
    request?.status === "pending" &&
      request.expiresAt.getTime() > Date.now() &&
      (await codeVersionSoleAdminNotice(request, person.id, context.authority, context.locale, db)),
  );
  return { state: "approval_pending", selfApproval };
}
/** Shared approval readiness for the version card and authoring handover. Never changes access. */
export async function codeVersionReadiness(
  code: Code,
  versionId: string,
  db: SQL,
  context: CodeContext,
): Promise<CodeActivationPreview["readiness"]> {
  try {
    await requireCodeVersionApproval(code, versionId, db);
    return { state: "ready" };
  } catch (error) {
    if (!(error instanceof CodeVersionError)) throw error;
    if (error.code !== "code_approval_required") return { state: "refused", code: error.code, message: error.message };
    const person = codePerson(context, true);
    if (!person.roles.includes("admin")) return { state: "approval_pending" };
    const [submission] = await db<
      { approval_id: string | null }[]
    >`SELECT approval_id FROM code.version_submissions WHERE version_id=${versionId}::uuid`;
    return pendingCodeVersionReadiness(submission?.approval_id ?? null, db, context);
  }
}
async function requireExecutionEditor(codeId: string, context: CodeResourceContext) {
  const person = codePerson(context, true);
  if (isAppSessionActor(context.authority.actor))
    throw new CodeDataError("FORBIDDEN", "Phone sessions cannot change Code execution authority.");
  if (person.roles.includes("admin") && canRepairAppAccess(context.authority)) requireCodePolicyAdmin(context, true);
  const proof = await context.permissions.require(codeRun, codeId, "write");
  if (!proof.ok) throw new CodeDataError("NOT_FOUND", "Code not found.");
  return person;
}
/** Read-only pause/resume preview, naming the exact active version and its future execution effects. */
export async function reviewCodeExecutionChange(
  codeId: string,
  paused: boolean,
  context: CodeResourceContext,
): Promise<CapabilityActionCallReview> {
  await requireExecutionEditor(codeId, context);
  return sql.begin(async (tx) => {
    await tx`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY`;
    const code = await findCode(codeId, tx);
    if (!code || code.state === "deleting") throw new CodeDataError("NOT_FOUND", "Code not found.");
    if (!code.activeVersionId) throw new CodeDataError("CONFLICT", "Activate a version before pausing or resuming it.");
    const version = await versionSnapshot(codeId, code.activeVersionId, tx);
    const approval = paused ? null : await requireCodeVersionApproval(code, code.activeVersionId, tx);
    // Only a manual pause leaves the pages open. After every other one, resuming lets people open them again.
    const reopened =
      paused || codeAllowsTrigger(code, "path") ? [] : manifestFor(version).entrypoints.flatMap(({ route }) => (route ? [route] : []));
    const { t, locale } = messages(context);
    return {
      locale,
      slots: { code: codeReviewSlot(code) },
      sentence: {
        action: paused ? t.pauseAction : t.resumeAction,
        running: paused ? t.pauseRunning : t.resumeRunning,
        done: paused ? t.pauseDone : t.resumeDone,
        confirm: paused ? t.pauseConfirm : t.resumeConfirm,
        decline: t.cancel,
      },
      ...(paused ? {} : { ask: reopened.length > 0 ? ("changes_access" as const) : ("keeps_working" as const) }),
      consequences: [
        ...(reopened.length > 0 ? [{ text: reopened.some((route) => route.public) ? t.resumeOpensPublic : t.resumeOpens }] : []),
        { text: paused ? t.pauseEffect : t.resumeEffect },
      ],
      view: {
        version: 1 as const,
        blocks: [
          {
            kind: "Text" as const,
            text:
              code.title +
              "\n\n" +
              JSON.stringify({
                codeId,
                activeVersionId: code.activeVersionId,
                sourceHash: version.source_hash,
                bundleHash: version.bundle_hash,
                before: code.state,
                pauseReason: code.pauseReason,
                after: paused ? "paused" : "active",
                approval,
              }),
          },
        ],
      },
    };
  });
}
/** Pause/resume admissions immediately; events arriving while paused are not replayed. Pending newer versions stay pending. */
export function setCodePaused(codeId: string, paused: true, context: CodeResourceContext): Promise<{ state: "paused" }>;
export function setCodePaused(codeId: string, paused: false, context: CodeResourceContext): Promise<{ state: "active" }>;
export async function setCodePaused(codeId: string, paused: boolean, context: CodeResourceContext) {
  const person = await requireExecutionEditor(codeId, context);
  let resumeVersionId: string | null = null;
  if (!paused) {
    const code = await findCode(codeId);
    if (!code) throw new CodeDataError("NOT_FOUND", "Code not found.");
    resumeVersionId = code.activeVersionId;
    if (resumeVersionId) await requireCodeEventAccess(code, resumeVersionId, context.signal);
  }
  return sql.begin(async (tx) => {
    await tx`SELECT singleton FROM code.policy WHERE singleton FOR SHARE`;
    await tx`SELECT id FROM code.codes WHERE id=${codeId} FOR UPDATE`;
    const code = await findCode(codeId, tx);
    if (!code || code.state === "deleting") throw new CodeDataError("NOT_FOUND", "Code not found.");
    if (!code.activeVersionId) throw new CodeDataError("CONFLICT", "Activate a version before pausing or resuming it.");
    if (!paused) await requireCodeVersionApproval(code, code.activeVersionId, tx);
    const state = paused ? ("paused" as const) : ("active" as const);
    if (code.state !== state) {
      if (paused) await cancelResourceEventSubscriptions(tx, CODE_EVENT_CONSUMER, codeId);
      else {
        if (code.activeVersionId !== resumeVersionId)
          throw new CodeDataError("CONFLICT", "The active version changed. Resume it again after checking its event places.");
        await syncCodeEventSubscriptions(code, code.activeVersionId, tx);
      }
      await tx`UPDATE code.codes SET state=${state},pause_reason=${paused ? "manual" : null},pause_rows='{}',pause_policy_revision=NULL WHERE id=${codeId}`;
      await audit.record(
        {
          action: paused ? "core.code.paused" : "core.code.resumed",
          outcome: "allowed",
          actor: { userId: person.id },
          target: { type: "code", id: codeId },
          requestId: context.requestId,
          metadata: { versionId: code.activeVersionId },
        },
        tx,
      );
    }
    return { state };
  });
}

/** Use the exact platform snapshot for direct capability approval reviews too. */
export async function reviewCodeVersionDecision(
  input: CodeVersionBinding & { comment?: string },
  outcome: CodeReviewDecision["outcome"],
  context: CodeResourceContext,
): Promise<CapabilityActionCallReview> {
  CodeReviewDecisionSchema.parse({ outcome, comment: input.comment });
  const person = requireCodePolicyAdmin(context, true);
  const submission = await submissionFor(input.codeId, input.versionId, context);
  const { comment, ...binding } = input;
  if (!sameBinding(binding, submission.binding) || !submission.approvalId)
    throw new CodeVersionError("code_comparison_stale", "Review does not match the submitted version.");
  const request = await approvals.get(submission.approvalId);
  if (!request?.details || !("sentence" in request.details)) throw new CodeDataError("CONFLICT", "Version review is unavailable.");
  const notice = await codeVersionSoleAdminNotice(request, person.id, context.authority, context.locale);
  const consequences = [
    ...(request.details.consequences ?? []),
    ...(notice ? [{ text: notice }] : []),
    ...(comment ? [{ text: comment }] : []),
  ];
  const details = { ...request.details, ...(consequences.length ? { consequences } : {}) };
  if (outcome === "approved") return details;
  const { t, locale } = messages(context);
  const { code } = await readCode(input.codeId, context);
  return {
    ...details,
    slots: { code: codeReviewSlot(code), version: { kind: "text", value: input.versionId } },
    locale,
    sentence:
      outcome === "changes_requested"
        ? { action: t.changesAction, running: t.changesRunning, done: t.changesDone, confirm: t.changesConfirm, decline: t.keepPending }
        : { action: t.rejectAction, running: t.rejectRunning, done: t.rejectDone, confirm: t.decline, decline: t.keepPending },
  };
}
