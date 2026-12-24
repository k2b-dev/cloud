import { CODE_CHECK_LIMITS, CodeCheckResultSchema, CodeTestCaseSchema, CodeTestMockSchema, CodeTestResultSchema } from "@k2b/cloud/code";
import {
  CapabilityAppIdSchema,
  CODE_READ_MODEL_LIST_LIMIT,
  CodeCheckedVersionManifestSchema,
  CodeReadModelExampleSchema,
  CodeReadModelNoticeSchema,
  codeOwnerLookup,
} from "@k2b/cloud/contracts";
import { AppEventEnvelopeSchema } from "@k2b/cloud/events";
import { z } from "zod";
import { codeActivationContracts } from "./activation-contracts";
import { CodeIdSchema, type CodeOwner, CodeOwnerSchema, CodeSchema, CodeSourceFilesSchema, codeQueryContracts } from "./contracts";
import { codePolicyContracts } from "./policy-contracts";
import { CodeReviewInputSchema, CodeReviewSchema, CodeReviewWaitInputSchema } from "./review-contracts";
import { codeSchedulingContracts } from "./scheduling-contracts";
import { codeSecretContracts } from "./secret-contracts";
import { CodeVersionDiffFileSchema, CodeVersionSummarySchema, codeVersionContracts } from "./version-contracts";

/** Schedule returned by init for personal CLI and chat checkouts. */
export const CODE_INITIAL_SOURCE =
  'import { app } from "@sdk";\n\napp.schedule({ cron: "0 8 * * 1", name: "monday" }, async () => {\n});\nexport default app;\n';
/** Resource- and app-owned Code starts with a signed-in page. */
export const CODE_INITIAL_PAGE_SOURCE = `import { app, html } from "@sdk";

// Example figures: replace them with data from your SDK calls.
const orders = [
  { order: "A-1042", customer: "Lindner GmbH", status: "open", placed: "2026-11-06", total: 1290 },
  { order: "A-1041", customer: "Café Morgen", status: "shipped", placed: "2026-11-05", total: 342.5 },
  { order: "A-1040", customer: "Studio Weiss", status: "shipped", placed: "2026-11-04", total: 860 },
  { order: "A-1039", customer: "Lindner GmbH", status: "late", placed: "2026-10-30", total: 2140 },
];
const states = {
  open: { label: "Open", tone: "info" },
  shipped: { label: "Shipped", tone: "ok" },
  late: { label: "Late", tone: "bad" },
} as const;
// Add the Cloud group IDs allowed to see and change these orders. Empty denies access.
const allowedGroupIds: string[] = [];

// Runs before every later HTTP route, including POSTs. SDK calls still use this Code's rights.
// Scope this middleware to a private prefix if you add public routes; public routes get c.user === null.
app.use(async (c, next) => {
  if (!c.user?.groupIds.some(id => allowedGroupIds.includes(id)))
    return c.json({ error: "forbidden" }, 403);
  return next();
});

const euro = new Intl.NumberFormat("en", { style: "currency", currency: "EUR" });

// A page is HTML: values are escaped, the kit's classes style it, and Cloud shows it in a sandboxed frame.
app.get("/", c => html\`
  <title>Orders</title>
  <main class="page">
    <h1>Orders</h1>
    <div class="stats">
      <div class="stat"><span>Open orders</span><strong>12</strong><small>15 last week</small></div>
      <div class="stat"><span>Shipped this week</span><strong>34</strong><small>30 last week</small></div>
      <div class="stat"><span>Revenue</span><strong>\${euro.format(18420)}</strong><small>\${euro.format(17190)} last week</small></div>
    </div>
    <section class="section">
      <h2>Latest orders</h2>
      <table class="table">
        <thead><tr><th>Order</th><th>Customer</th><th>Status</th><th>Placed</th><th class="num">Total</th></tr></thead>
        <tbody>\${orders.map(row => html\`
          <tr>
            <td>\${row.order}</td>
            <td>\${row.customer}</td>
            <td><span class="badge" data-tone="\${states[row.status as keyof typeof states].tone}">\${states[row.status as keyof typeof states].label}</span></td>
            <td>\${row.placed}</td>
            <td class="num">\${euro.format(row.total)}</td>
          </tr>\`)}
        </tbody>
      </table>
    </section>
    <section class="section">
      <h2>Add an order</h2>
      <!-- The kit sends a form to its own route through Cloud and shows the page again. -->
      <form method="post" action="/orders">
        <label class="field"><span>Customer</span><input name="customer" required></label>
        <label class="field"><span>Total</span><input name="total" type="number" step="0.01"></label>
        <button class="btn primary">Add</button>
      </form>
    </section>
  </main>
\`);
app.post("/orders", c => {
  // Save the order with an SDK call here, then show the page again.
  return c.redirect("/");
});
export default app;
`;
/** Personal Code starts with a schedule; it may add routes, which run with its owner's mandate. */
export function codeInitialFiles(owner: CodeOwner) {
  return { entry: "code.ts", files: { "code.ts": owner.kind === "person" ? CODE_INITIAL_SOURCE : CODE_INITIAL_PAGE_SOURCE } };
}
/** Local editor checking uses the same description-only JSX factory as the checker. */
export const CODE_PROJECT_TSCONFIG = {
  compilerOptions: {
    target: "ESNext",
    module: "ESNext",
    moduleResolution: "Bundler",
    strict: true,
    noEmit: true,
    jsx: "react",
    jsxFactory: "jsx",
    paths: { "@sdk": ["./sdk/sdk.d.ts"] },
  },
  include: ["**/*.ts", "**/*.tsx"],
  exclude: ["sdk"],
};
/** Versioned local code.json. IDs determine folders; title and owner remain metadata. Never stores credentials. */
export const CodeProjectSchema = z
  .object({
    version: z.literal(1),
    codeId: CodeIdSchema,
    title: z.string().min(1).max(200),
    owner: CodeOwnerSchema,
    entry: z.string().default("code.ts"),
    baseVersionId: z.uuid().nullable(),
  })
  .strict();
export type CodeProject = z.infer<typeof CodeProjectSchema>;
/** Stable CLI/chat failure, including the complete C8 comparison on a stale push. No stack or process identity. */
export const CodeAuthoringErrorSchema = z
  .object({
    version: z.literal(1),
    error: z.object({ code: z.string(), message: z.string(), details: z.json().nullable() }).strict(),
  })
  .strict();
export type CodeAuthoringError = z.infer<typeof CodeAuthoringErrorSchema>;
/** Permission presentation from live authorized readers; unavailable titles are null, never guessed. */
export const CodeAuthoringPermissionSchema = z
  .object({
    operation: z.string(),
    target: z.object({ type: z.string(), id: z.string().nullable() }).strict().nullable(),
    title: z.string().nullable(),
    typeTitle: z.string().nullable(),
    own: z.boolean(),
    file: z.string(),
    line: z.number().int().positive(),
    /** Sorted entrypoints whose handler makes this call, as the checker placed it; absent when it could not. */
    entrypoints: z.array(z.string().min(1)).min(1).optional(),
    status: z.enum(["new", "existing"]),
  })
  .strict();
export type CodeAuthoringPermission = z.infer<typeof CodeAuthoringPermissionSchema>;
const source = z
  .object({ codeId: CodeIdSchema, files: CodeSourceFilesSchema, entry: z.string().min(1).max(512).default("code.ts") })
  .strict();
const check = z
  .object({
    version: z.literal(1),
    result: CodeCheckResultSchema,
    manifest: CodeCheckedVersionManifestSchema.nullable(),
    permissions: z.array(CodeAuthoringPermissionSchema),
  })
  .strict();
const pulled = z.object({ version: z.literal(1), config: CodeProjectSchema, files: CodeSourceFilesSchema }).strict();
/** The next human step, never an instruction for Gustav to approve or activate. */
export const CodeSubmissionNextStepSchema = z.discriminatedUnion("next", [
  z.object({ next: z.literal("admin_approval"), who: z.enum(["cloud_admin", "you"]) }).strict(),
  z.object({ next: z.literal("switch_on"), who: z.enum(["personal_owner", "owner_manager"]) }).strict(),
  z.object({ next: z.literal("revise"), who: z.literal("code_editor") }).strict(),
  z.object({ next: z.literal("check_status"), who: z.literal("code_editor") }).strict(),
]);
const submitted = z
  .object({
    version: z.literal(1),
    submission: codeVersionContracts.submit.data,
    /** Which version keeps running meanwhile; null when none runs. Added field: consumers may ignore it. */
    runningVersion: z.number().int().positive().nullable().optional(),
    /** Absent on older responses. check_status means saved, but current readiness could not be read. */
    nextStep: CodeSubmissionNextStepSchema.optional(),
  })
  .strict();
/** Local source compared with its saved base and the current server version. No filesystem paths. */
export const CodeLocalStatusSchema = z
  .object({
    code: CodeSchema,
    permission: z.enum(["reader", "editor"]),
    baseVersionId: z.uuid().nullable(),
    baseCurrent: z.boolean(),
    modified: z.boolean(),
    latest: codeVersionContracts.submit.data.nullable(),
  })
  .strict();
/** Stable aggregate for every discovered local code.json, ordered by Code ID. */
export const CodeWorkspaceStatusSchema = z.object({ version: z.literal(1), items: z.array(CodeLocalStatusSchema) }).strict();
/** Single source of truth for C18 CLI and C19 chat tools. Success values are printed unchanged by --json.
 * v1 has no elapsed times or machine paths. Test/simulate reuse C17's deterministic fake-only result verbatim.
 * HTTP authoring endpoints use POST /api/code/authoring/<key>; failures use CodeAuthoringErrorSchema.
 */
export const codeAuthoringContracts = {
  review: { input: CodeReviewInputSchema, data: CodeReviewSchema },
  reviewRequestAgain: { input: CodeReviewInputSchema.omit({ before: true }), data: codeVersionContracts.submit.data },
  reviewStop: {
    input: CodeReviewInputSchema.omit({ before: true }),
    data: z
      .object({
        status: z.enum(["stopped", "too_late"]),
        submittedVersionId: z.uuid().nullable(),
        submittedNumber: z.number().int().positive().nullable(),
      })
      .strict(),
  },
  reviewWait: { input: CodeReviewWaitInputSchema, data: CodeReviewSchema },
  withdraw: { input: CodeReviewInputSchema.omit({ before: true }), data: codeVersionContracts.submit.data },
  init: {
    input: z.object({ title: z.string().min(1).max(200), owner: CodeOwnerSchema.optional() }).strict(),
    data: pulled,
  },
  ownerResolve: {
    input: codeOwnerLookup.input.extend({ appId: CapabilityAppIdSchema }).strict(),
    data: z.object({ version: z.literal(1), owner: CodeOwnerSchema, title: z.string().min(1).max(500) }).strict(),
  },
  show: { input: codeQueryContracts.read.input, data: codeQueryContracts.read.data.extend({ version: z.literal(1) }) },
  pull: { input: z.object({ codeId: CodeIdSchema }).strict(), data: pulled },
  pullAll: {
    input: z.object({ cursor: CodeIdSchema.optional() }).strict(),
    data: z.object({ version: z.literal(1), items: z.array(pulled), nextCursor: CodeIdSchema.nullable() }).strict(),
  },
  status: {
    input: z.object({ config: CodeProjectSchema, files: CodeSourceFilesSchema }).strict(),
    data: CodeWorkspaceStatusSchema,
  },
  runs: { input: codeQueryContracts.runList.input, data: codeQueryContracts.runList.data.extend({ version: z.literal(1) }) },
  runRead: { input: codeQueryContracts.runRead.input, data: codeQueryContracts.runRead.data.extend({ version: z.literal(1) }) },
  pause: { input: codeVersionContracts.pause.input, data: codeVersionContracts.pause.data.extend({ version: z.literal(1) }) },
  resume: { input: codeVersionContracts.resume.input, data: codeVersionContracts.resume.data.extend({ version: z.literal(1) }) },
  policyRead: { input: codePolicyContracts.read.input, data: codePolicyContracts.read.data.extend({ version: z.literal(1) }) },
  policyEffective: {
    input: codePolicyContracts.effective.input,
    data: codePolicyContracts.effective.data.extend({ version: z.literal(1) }),
  },
  policyPreview: { input: codePolicyContracts.preview.input, data: codePolicyContracts.preview.data.extend({ version: z.literal(1) }) },
  policyUpdate: { input: codePolicyContracts.update.input, data: codePolicyContracts.update.data.extend({ version: z.literal(1) }) },
  secretSet: { input: codeSecretContracts.set.input, data: codeSecretContracts.set.data.extend({ version: z.literal(1) }) },
  secretList: { input: codeSecretContracts.list.input, data: codeSecretContracts.list.data.extend({ version: z.literal(1) }) },
  secretDelete: { input: codeSecretContracts.delete.input, data: codeSecretContracts.delete.data.extend({ version: z.literal(1) }) },
  secretCheck: {
    input: codeSecretContracts.checkBinding.input,
    data: codeSecretContracts.checkBinding.data.extend({ version: z.literal(1) }),
  },
  sdk: {
    input: z.object({ codeId: CodeIdSchema }).strict(),
    data: z.object({ version: z.literal(1), files: CodeSourceFilesSchema }).strict(),
  },
  check: { input: source, data: check },
  test: { input: source.extend({ tests: CodeSourceFilesSchema, trace: z.boolean().default(false) }), data: CodeTestResultSchema },
  simulate: {
    input: source.extend({ fixture: CodeTestCaseSchema, trace: z.boolean().default(false) }),
    data: CodeTestResultSchema,
  },
  simulateEvent: {
    input: z
      .object({ codeId: CodeIdSchema, versionId: z.uuid(), event: AppEventEnvelopeSchema, mocks: z.array(CodeTestMockSchema).max(100) })
      .strict(),
    data: CodeTestResultSchema,
  },
  push: {
    input: source.extend({
      baseVersionId: z.uuid().nullable(),
      tests: CodeSourceFilesSchema.optional(),
      summary: CodeVersionSummarySchema.optional(),
    }),
    data: submitted,
  },
  submit: {
    input: source.extend({
      baseVersionId: z.uuid().nullable(),
      tests: CodeSourceFilesSchema.optional(),
      summary: CodeVersionSummarySchema.optional(),
    }),
    data: submitted,
  },
  /** Submits the latest source once more, for a page without a local project: it picks up changed secret bindings. */
  resubmit: { input: z.object({ codeId: CodeIdSchema, baseVersionId: z.uuid() }).strict(), data: submitted },
  diff: {
    input: z.object({ codeId: CodeIdSchema, versionId: z.uuid() }).strict(),
    data: z.object({ version: z.literal(1), diff: codeVersionContracts.diff.data }).strict(),
  },
  activate: {
    input: codeActivationContracts.activate.input,
    data: z.object({ version: z.literal(1), activation: codeActivationContracts.activate.data }).strict(),
  },
  run: {
    input: codeSchedulingContracts.start.input.extend({ idempotencyKey: z.string().min(1).max(96) }),
    data: z.object({ version: z.literal(1), run: codeSchedulingContracts.start.data }).strict(),
  },
} as const;
export type CodeAuthoringCommand = keyof typeof codeAuthoringContracts;
export type CodeAuthoringInput<K extends CodeAuthoringCommand> = z.output<(typeof codeAuthoringContracts)[K]["input"]>;
export type CodeAuthoringData<K extends CodeAuthoringCommand> = z.infer<(typeof codeAuthoringContracts)[K]["data"]>;
/** Same request budget as the isolated checker, enforced before parsing on HTTP and before sending local source. */
export const CODE_AUTHORING_REQUEST_BYTES = CODE_CHECK_LIMITS.requestBytes;
/** Complete conflict rows, kept separate from a formatted human diff. */
export const CodeAuthoringConflictSchema = z.object({ latestVersionId: z.uuid().nullable(), files: z.array(CodeVersionDiffFileSchema) });

/** Compact chat write result: contents remain in the server-held draft. */
export const CodeChatDraftSummarySchema = z
  .object({
    version: z.literal(1),
    draft: z
      .object({
        codeId: CodeIdSchema,
        entry: z.string(),
        baseVersionId: z.uuid().nullable(),
        files: z.array(z.object({ path: z.string(), bytes: z.number().int().nonnegative() }).strict()),
        tests: z.array(z.object({ path: z.string(), bytes: z.number().int().nonnegative() }).strict()),
        expiresAt: z.iso.datetime(),
      })
      .strict(),
  })
  .strict();

/**
 * Chat check result: the CLI contract without the checked bundle, which only costs the model tokens. The bundle's hash
 * stays in `manifest.hashes.bundle`; submit checks the same draft again and stores its own bundle.
 */
/**
 * What the chat shows of a check, a test or a simulation: Cloud's sentences beside the exact data for the model. The
 * person reads notices with their consequence, what the Code may do, and tried examples; never source, a file, a line,
 * a diagnostic code or an ID.
 */
export const CodeChatStepWordsSchema = z.strictObject({
  notices: z.array(CodeReadModelNoticeSchema).max(CODE_READ_MODEL_LIST_LIMIT),
  mayDo: z
    .array(z.strictObject({ text: z.string(), isNew: z.boolean() }))
    .max(CODE_READ_MODEL_LIST_LIMIT)
    .optional(),
  examples: z
    .strictObject({
      passed: z.number().int().nonnegative(),
      total: z.number().int().nonnegative(),
      summary: z.string(),
      explanation: z.string(),
      items: z.array(CodeReadModelExampleSchema).max(CODE_READ_MODEL_LIST_LIMIT),
    })
    .optional(),
});
export const CodeChatCheckDataSchema = check.extend({
  result: z.discriminatedUnion("ok", [CodeCheckResultSchema.options[0], CodeCheckResultSchema.options[1].omit({ bundle: true })]),
  words: CodeChatStepWordsSchema,
});
/** The chat's test and simulation result: the exact `cld code test` JSON for the model, and its words for the person. */
export const CodeChatTestDataSchema = CodeTestResultSchema.extend({ words: CodeChatStepWordsSchema });

/** Chat-only additive inputs. HTTP and CLI continue to require their complete source contracts. */
export const codeChatAuthoringInputs = {
  check: codeAuthoringContracts.check.input.partial({ files: true, entry: true }).extend({ entry: source.shape.entry.unwrap().optional() }),
  test: codeAuthoringContracts.test.input
    .partial({ files: true, entry: true, tests: true })
    .extend({ entry: source.shape.entry.unwrap().optional() }),
  simulate: codeAuthoringContracts.simulate.input
    .partial({ files: true, entry: true })
    .extend({ entry: source.shape.entry.unwrap().optional() }),
  submit: codeAuthoringContracts.submit.input
    .partial({ files: true, entry: true, baseVersionId: true, tests: true })
    .extend({ entry: source.shape.entry.unwrap().optional() }),
  write: z
    .object({
      codeId: CodeIdSchema.optional(),
      project: codeAuthoringContracts.pull.data.optional(),
      path: CodeSourceFilesSchema.keyType,
      content: z.string().optional(),
      delete: z.literal(true).optional(),
      renameTo: CodeSourceFilesSchema.keyType.optional(),
    })
    .strict()
    .refine(
      (input) =>
        Number(input.codeId !== undefined) + Number(input.project !== undefined) === 1 &&
        Number(input.content !== undefined) + Number(input.delete !== undefined) + Number(input.renameTo !== undefined) === 1 &&
        (input.project === undefined || input.content !== undefined),
      "Provide exactly one of codeId/project and one of content/delete/renameTo; project requires content.",
    ),
};
