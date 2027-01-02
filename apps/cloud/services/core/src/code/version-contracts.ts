import { CodeCheckedVersionManifestSchema, CodeSecretVersionBindingSchema, CodeVersionPermissionSchema } from "@k2b/cloud/contracts";
import { CODE_VERSION_CARD_BATCH_LIMIT } from "@k2b/cloud/contracts/code-version-cards";

export {
  type CodeCheckedVersionManifest,
  CodeCheckedVersionManifestSchema,
  type CodeVersionPermission,
  CodeVersionPermissionSchema,
} from "@k2b/cloud/contracts";

import { z } from "zod";
import { CodeTimestampSchema as at, CodeIdSchema, CodeSourceFilesSchema, CodeUuidSchema, CodeVersionSchema } from "./contracts";
import { CodePolicyRowSchema } from "./policy-contracts";
import { CodeReviewOutcomeSchema, CodeSubmissionOriginSchema } from "./review-contracts";

const hash = z
  .string()
  .regex(/^[a-f0-9]{64}$/)
  .describe("Lowercase SHA-256.");
/** Exact comparison evidence. Decisions must send this unchanged from version.diff or submit. */
export const CodeVersionBindingSchema = z
  .object({
    codeId: CodeIdSchema,
    versionId: z.uuid().describe("Saved version UUID."),
    sourceHash: hash,
    bundleHash: hash,
    manifestHash: hash,
    comparisonVersionId: z.uuid().nullable().describe("Baseline UUID or null."),
    comparisonSourceHash: hash.nullable().describe("Baseline source hash or null."),
    comparisonBundleHash: hash.nullable().describe("Baseline bundle hash or null."),
  })
  .strict();
/** A version's summary fits the second line of the Code page's version switcher, as a commit subject does. */
export const CODE_VERSION_SUMMARY_CHARACTERS = 120;
/**
 * What a version changes, in one line of everyday words; it has the same readers as the version's explanation. Kept in
 * one canonical form: trimmed (JavaScript white space), not empty, at most 120 characters counted as code points, and
 * without CR, LF, vertical tab, form feed, NEL, U+2028 or U+2029. The CHECK on `code.version_submissions.summary`
 * (migrate/core/code-versions.ts) states the same rule for the stored value.
 */
export const CodeVersionSummarySchema = z
  .string()
  .trim()
  .min(1)
  .regex(/^[^\n\r\v\f\u0085\u2028\u2029]*$/, "One line, without line or paragraph breaks.")
  .refine((value) => [...value].length <= CODE_VERSION_SUMMARY_CHARACTERS, `At most ${CODE_VERSION_SUMMARY_CHARACTERS} characters.`)
  .describe(
    `What this version changes compared with the one before, in one line of at most ${CODE_VERSION_SUMMARY_CHARACTERS} characters of everyday words in the person's language, such as "Frist von 14 auf 10 Tage" or "CSV-Download dazu"; no IDs or code names.`,
  );
/** Hash and baseline binding, also persisted independently of expiring platform requests. */
export type CodeVersionBinding = z.infer<typeof CodeVersionBindingSchema>;
/** Full ordered rows, directly assignable to @k2b/ui CodeDiffFile; no hunk truncation or hidden context. */
export const CodeVersionDiffFileSchema = z
  .object({
    path: z.string(),
    lines: z.array(z.object({ kind: z.enum(["same", "add", "del"]), text: z.string() }).strict()),
  })
  .strict();
/** Full file rows for CodeDiff, including unchanged files and deleted files. */
export type CodeVersionDiffFile = z.infer<typeof CodeVersionDiffFileSchema>;
export const CodeVersionDecisionSchema = z
  .object({
    approved: z.boolean(),
    outcome: CodeReviewOutcomeSchema,
    comment: z.string().nullable(),
    decidedBy: CodeUuidSchema.nullable(),
    decidedAt: at,
    soleAdmin: z.boolean(),
    label: z.string(),
  })
  .strict();
/** Receipt for version lists; sole-admin self-approval is explicitly labelled in the requested locale. */
export type CodeVersionDecision = z.infer<typeof CodeVersionDecisionSchema>;
const submission = z
  .object({
    version: CodeVersionSchema,
    binding: CodeVersionBindingSchema,
    status: z.enum([
      "submitted",
      "pending",
      "approved",
      "revoked",
      "rejected",
      "changes_requested",
      "withdrawn",
      "superseded",
      "expired",
      "cancelled",
    ]),
    approvalId: CodeUuidSchema.nullable(),
    decision: CodeVersionDecisionSchema.nullable(),
    origin: CodeSubmissionOriginSchema.optional(),
    /** The author's one line on what the version changes; null when it was submitted without one. */
    summary: z.string().nullable().optional(),
    /**
     * When the version last ran, in version lists only: from its latest switch-on until another version was switched on
     * after it (`until` null while it still is the one switched on); null when it never was switched on.
     */
    active: z.object({ from: at, until: at.nullable() }).strict().nullable().optional(),
  })
  .strict();
/** Submission metadata consumed by version lists, activation, CLI and approval UI. */
export type CodeVersionSubmission = z.infer<typeof submission>;
/** C8 capability schemas. Base conflicts carry latestVersionId and diffRead in error.details; rows are included when the transport budget permits. */
export const codeVersionContracts = {
  submit: {
    input: z
      .object({
        codeId: CodeIdSchema,
        sourceFiles: CodeSourceFilesSchema.describe("Complete relative-path to exact source text map from the checker request."),
        bundle: z.string().describe("Exact checked UTF-8 ESM bundle; do not reformat it."),
        manifest: CodeCheckedVersionManifestSchema.describe(
          "Complete immutable checker evidence with the original entry and current policy classifications.",
        ),
        baseVersionId: z.uuid().nullable().describe("Latest saved version UUID, or null for the first push."),
        tests: CodeSourceFilesSchema.optional().describe(
          "Declarative test/**/*.json fixtures. Core runs them against fake data at submission and records the result for reviewers; a failing test does not refuse the version.",
        ),
        summary: CodeVersionSummarySchema.optional(),
      })
      .strict(),
    data: submission,
  },
  diff: {
    input: z.object({ codeId: CodeIdSchema, versionId: z.uuid().describe("Immutable version UUID to compare.") }).strict(),
    data: z
      .object({
        binding: CodeVersionBindingSchema,
        staleComparison: z.boolean(),
        files: z.array(CodeVersionDiffFileSchema),
        secrets: z.array(CodeSecretVersionBindingSchema),
        permissions: z.array(CodeVersionPermissionSchema),
        policyRows: z.array(CodePolicyRowSchema),
      })
      .strict(),
  },
  diffRead: {
    input: z
      .object({
        codeId: CodeIdSchema,
        versionId: z.uuid().describe("Saved version UUID."),
        comparisonVersionId: z.uuid().nullable().describe("Baseline UUID or null."),
        offset: z.number().int().nonnegative().default(0).describe("Returned nextOffset; initially 0."),
        // At most 3 UTF-8 bytes per UTF-16 character (JSON escaping costs at most 2), leaving room under 256 KiB.
        length: z.number().int().min(1).max(65_536).default(65_536).describe("UTF-16 chunk limit, at most 65536."),
      })
      .strict(),
    data: z.object({ content: z.object({ text: z.string(), nextOffset: z.number().int().nullable() }).strict() }).strict(),
  },
  list: {
    input: z
      .object({
        codeId: CodeIdSchema,
        before: z.number().int().positive().optional().describe("Exclusive nextBefore number."),
        limit: z.number().int().min(1).max(CODE_VERSION_CARD_BATCH_LIMIT).default(20).describe("Receipt limit, at most 50."),
      })
      .strict(),
    data: z.object({ items: z.array(submission), nextBefore: z.number().int().positive().nullable() }).strict(),
  },
  decide: { input: CodeVersionBindingSchema, data: submission },
  revoke: {
    input: z.object({ codeId: CodeIdSchema, versionId: z.uuid().describe("Approved version UUID.") }).strict(),
    data: z.object({ state: z.enum(["draft", "active", "paused"]), versionId: z.uuid() }).strict(),
  },
  pause: { input: z.object({ codeId: CodeIdSchema }).strict(), data: z.object({ state: z.literal("paused") }).strict() },
  resume: { input: z.object({ codeId: CodeIdSchema }).strict(), data: z.object({ state: z.literal("active") }).strict() },
} as const;
