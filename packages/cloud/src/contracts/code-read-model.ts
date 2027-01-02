import { z } from "zod";

/** Platform-owned presentation for all Code surfaces. Keys are for navigation, never display text. */
export const CODE_READ_MODEL_LIST_LIMIT = 50;
export const CODE_READ_MODEL_RECENT_LIMIT = 6;
export const CODE_READ_MODEL_TIMELINE_LIMIT = 200;
const count = z.number().int().nonnegative();
const text = z.string();
// The date-time pattern is long and repeats; the registry manifest of Core carries it once per Query.
const at = z.iso.datetime().meta({ id: "CodeReadModelTimestamp" });
const list = <T extends z.ZodType>(item: T) =>
  z.strictObject({ items: z.array(item).max(CODE_READ_MODEL_LIST_LIMIT), more: count, moreText: text.nullable() });
export const CodeReadModelRowSchema = z.strictObject({
  text,
  note: text.optional(),
  href: text.optional(),
  app: text.optional(),
  icon: text.optional(),
  state: z.enum(["succeeded", "replayed", "refused", "unknown"]).optional(),
});
// Introduction, removal and approval decisions share this fact once in the registry manifest.
const rightVersion = z.strictObject({ id: z.uuid(), number: z.number().int().positive(), at }).meta({ id: "CodeRightVersion" });
const rightDecision = z
  .strictObject({
    version: rightVersion,
    at,
    /** Directory visibility applies to the deciding person too. Null also covers a deleted account. */
    by: z.strictObject({ name: text }).nullable(),
  })
  .meta({ id: "CodeRightDecision" });
export const CodeReadModelRightSchema = z.strictObject({
  operation: text,
  title: text,
  targetLabel: text,
  /** Static target only after its canonical reader authorized it. Dynamic and hidden targets have no ref. */
  target: z.strictObject({ type: text, id: text }).nullable(),
  /** Independent reader hint when Core's nested Query budget could not resolve the target. */
  targetHint: z.strictObject({ ref: z.strictObject({ type: text, id: text }), text }).optional(),
  kind: z.enum(["query", "action"]).nullable(),
  introduced: rightVersion.nullable(),
  /** Approval of the displayed version; never a resource share or evidence of current access. */
  granted: rightDecision.nullable(),
  revoked: rightDecision.nullable(),
  /** A dropped declaration is distinct from a withdrawn administrator approval. */
  removedIn: rightVersion.nullable(),
  /** Current effective policy; null when the operation or policy is unavailable. */
  policy: z.enum(["automatic", "admin", "never"]).nullable(),
});
export type CodeReadModelRight = z.infer<typeof CodeReadModelRightSchema>;
export const CodeReadModelChangeSchema = z.strictObject({
  kind: z.enum(["add", "remove", "same"]),
  text,
  note: text.optional(),
  requiresApproval: z.boolean().optional(),
  approvalReason: text.optional(),
  accessLabel: text.optional(),
});
export const CodeReadModelNoticeSchema = z.strictObject({
  severity: z.enum(["warning", "block"]),
  text,
  consequence: text,
  code: z.literal("chat_missing").optional(),
});
export const CodeReadModelExampleSchema = z.strictObject({
  name: text,
  modelLabel: text,
  state: z.enum(["succeeded", "failed"]),
  status: text,
  sentence: text,
  differences: z.array(z.strictObject({ subject: text.optional(), expected: text, actual: text })).max(4),
});
export const CodeVersionReadModelSchema = z.strictObject({
  versionId: z.uuid(),
  number: z.number().int().positive(),
  submittedAt: at,
  locale: text,
  description: z.strictObject({ state: z.enum(["visible", "missing", "restricted"]), text: text.nullable(), modelLabel: text }),
  assurance: text,
  mayDo: list(
    CodeReadModelRowSchema.extend({
      /** Resolve a static target or current bound chat with an independent canonical reader as the viewer. */
      target: z.strictObject({ ref: z.strictObject({ type: text, id: text }), text }).optional(),
    }),
  ).extend({
    /** Detailed facts, including dropped declarations. `more` counts omitted current rights only. Absent if not loaded. */
    rights: list(CodeReadModelRightSchema).optional(),
  }),
  timing: list(CodeReadModelRowSchema),
  changes: z.strictObject({
    state: z.enum(["first", "changed", "access_same_behavior_changed", "same", "unavailable"]),
    approval: z.strictObject({ count, reason: text, accessLabel: text.nullable(), withoutLabel: text }).nullable().optional(),
    text,
    rows: list(CodeReadModelChangeSchema),
    assurance: text,
  }),
  examples: z.strictObject({
    state: z.enum(["passed", "failed", "none", "unavailable"]),
    passed: count,
    total: count,
    summary: text,
    explanation: text,
    // Core additionally bounds this list by the installation's CodeTestLimits.cases.
    items: z.array(CodeReadModelExampleSchema),
  }),
  notices: list(CodeReadModelNoticeSchema),
});
export type CodeVersionReadModel = z.infer<typeof CodeVersionReadModelSchema>;
export type CodeReadModelRow = z.infer<typeof CodeReadModelRowSchema>;
export type CodeReadModelChange = z.infer<typeof CodeReadModelChangeSchema>;
export type CodeReadModelNotice = z.infer<typeof CodeReadModelNoticeSchema>;
export type CodeReadModelExample = z.infer<typeof CodeReadModelExampleSchema>;

export const CodeRunReadModelSchema = z.strictObject({
  runId: z.uuid(),
  title: text,
  state: z.enum(["queued", "running", "succeeded", "failed", "skipped"]),
  status: text,
  at,
  reason: text.nullable(),
  untilThen: list(CodeReadModelRowSchema),
  complete: z.boolean(),
});
export type CodeRunReadModel = z.infer<typeof CodeRunReadModelSchema>;
export const CodeActivityReadModelSchema = z.strictObject({
  week: at,
  counters: list(z.strictObject({ key: text, automationKey: text, text, count })),
  recent: z
    .array(
      CodeReadModelRowSchema.extend({
        at,
        runId: z.uuid(),
        /** Resolve through a separate canonical reader as the person; never display ref identifiers. */
        target: z.strictObject({ ref: z.strictObject({ type: text, id: text }), text }).optional(),
      }),
    )
    .max(CODE_READ_MODEL_RECENT_LIMIT),
  timeline: z.strictObject({
    from: at,
    to: at,
    marks: z
      .array(
        z.strictObject({
          at,
          state: z.enum(["queued", "running", "succeeded", "failed", "skipped", "planned", "group"]),
          count,
          runId: z.uuid().optional(),
        }),
      )
      .max(CODE_READ_MODEL_TIMELINE_LIMIT),
    total: count,
  }),
});
export type CodeActivityReadModel = z.infer<typeof CodeActivityReadModelSchema>;
export const codeReadModelContracts = {
  version: {
    input: z.strictObject({
      codeId: text.describe("Automation ID."),
      versionId: z.uuid().describe("Version UUID."),
      comparisonVersionId: z.uuid().nullable().optional().describe("Comparison UUID; omit for submitted baseline, null for none."),
    }),
    data: CodeVersionReadModelSchema,
  },
  run: {
    input: z.strictObject({ codeId: text.describe("Automation ID."), runId: z.uuid().describe("Run UUID.") }),
    data: CodeRunReadModelSchema,
  },
  activity: {
    input: z.strictObject({
      codeId: text.describe("Automation ID."),
      day: z.iso.date().describe("Local ISO date."),
      timeZone: text.describe("IANA time zone."),
    }),
    data: CodeActivityReadModelSchema,
  },
} as const;
