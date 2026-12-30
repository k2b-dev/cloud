/**
 * The capability contracts a browser needs to call capabilities and show their results: calls, results, errors,
 * reviews, resource views and search. They carry none of the manifest and definition schemas, so a page that calls a
 * capability does not load them. `./capabilities` re-exports everything here.
 */
import { z } from "zod";
import { assertViewData, BoundViewSchema, checkViewBinding, ViewSchema } from "#block-view-schema";
import { blockDataAtPath } from "../blocks/path";
import type { BlockView } from "../blocks/schema";
import type { CapabilityManifest, CapabilityQueryManifest } from "./capabilities";
import { type CapabilityStream, CapabilityStreamSchema } from "./capability-streams";
import {
  type CloudResourceRef,
  type CloudResourceReference,
  CloudResourceReferenceSchema,
  CloudResourceRefSchema,
} from "./resource-reference";
import { AuthenticatedPrincipalSchema } from "./shared";

export const CAPABILITY_PROTOCOL_VERSION = 2 as const;
/** Dashboard tile size transported by Core as invocation metadata, outside the Query input. */
export const CAPABILITY_WIDGET_SIZE_HEADER = "x-cloud-widget-size";
export const CAPABILITY_MAX_REQUEST_BYTES = 256 * 1024;
export { CAPABILITY_MAX_RESULT_BYTES } from "./capability-limits";
export const CAPABILITY_MAX_CATALOG_BYTES = 2 * 1024 * 1024;
export const CAPABILITY_APP_ID_MAX_LENGTH = 80;

export const CAPABILITY_FRAMEWORK_ERROR_CODES = {
  appUnavailable: "APP_UNAVAILABLE",
  appUpdateRequired: "APP_UPDATE_REQUIRED",
  capabilityNotFound: "CAPABILITY_NOT_FOUND",
  validationFailed: "VALIDATION_FAILED",
  schemaMismatch: "SCHEMA_MISMATCH",
  idempotencyKeyRequired: "IDEMPOTENCY_KEY_REQUIRED",
  idempotencyKeyNotAllowed: "IDEMPOTENCY_KEY_NOT_ALLOWED",
  idempotencyConflict: "IDEMPOTENCY_CONFLICT",
  idempotencyInProgress: "IDEMPOTENCY_IN_PROGRESS",
  idempotencyUncertain: "IDEMPOTENCY_UNCERTAIN",
  deadlineExceeded: "DEADLINE_EXCEEDED",
  actionOutcomeUnknown: "ACTION_OUTCOME_UNKNOWN",
  requestCancelled: "REQUEST_CANCELLED",
  invalidAppResponse: "INVALID_APP_RESPONSE",
  responseTooLarge: "RESPONSE_TOO_LARGE",
  internal: "INTERNAL",
} as const;

export const capabilityIdempotencyConflict = (
  message: string,
  details?: Record<string, unknown>,
): CapabilityError & { code: "IDEMPOTENCY_CONFLICT"; status: 409 } => ({
  code: CAPABILITY_FRAMEWORK_ERROR_CODES.idempotencyConflict,
  message,
  status: 409,
  ...(details ? { details } : {}),
});

/**
 * Cloud surface a capability invocation came from. The dispatcher resolves it
 * once, records it on the execution row, and forwards it to the owning app.
 */
export const CAPABILITY_ORIGINS = ["assistant", "mcp", "http", "app", "choice"] as const;
export type CapabilityOrigin = (typeof CAPABILITY_ORIGINS)[number];
export const CapabilityOriginSchema = z.enum(CAPABILITY_ORIGINS);

/** Visible content provenance. It is metadata, never an authorization input. */
export const CapabilityViaSchema = z.enum(["assistant", "mcp"]).nullable();
export type CapabilityVia = z.infer<typeof CapabilityViaSchema>;

/** Transports the resolved origin from the Cloud dispatcher to the app endpoint. */
export const CAPABILITY_ORIGIN_HEADER = "x-cloud-capability-origin";

export const CapabilityIdempotencyKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[\x21-\x7e]+$/, "Idempotency keys must contain only visible ASCII characters");

const CAPABILITY_LOCAL_ID_PATTERN = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/;
const CLOUD_PATH_PATTERN = /^\/(?![\\/])[^\\\u0000-\u001f\u007f]*$/;

export const CapabilityLocalIdSchema = z
  .string()
  .min(1)
  .max(100)
  .regex(CAPABILITY_LOCAL_ID_PATTERN, "Use a stable lower-case capability id");

/**
 * Canonical capability call shared by review, approval, execution and retry checks.
 * `capability` is the qualified ID (never the transport's `__` tool name).
 * An app-wide operation has a null target. Refs contain single resources only.
 */
export type NormalizedCapabilityCall<Input = unknown> = {
  capability: string;
  target: CloudResourceRef | null;
  refs: Readonly<Record<string, CloudResourceRef>>;
  input: Input;
};

/** Resource coordinates travel beside the domain input on every invocation transport. */
export const CapabilityInvocationBodySchema = z
  .object({
    input: z.unknown(),
    target: CloudResourceRefSchema.optional(),
    refs: z.record(z.string(), CloudResourceRefSchema).optional(),
  })
  .strict()
  .refine((body) => Object.hasOwn(body, "input"), { path: ["input"], message: "Input is required" });
export type CapabilityInvocationBody = z.infer<typeof CapabilityInvocationBodySchema>;

/** JSON form of NormalizedCapabilityCall, suitable for durable approval and execution snapshots. */
export const NormalizedCapabilityCallSchema = z
  .object({
    // App ID (80), separator, and local operation ID (100), including legacy maximum-length calls.
    capability: z
      .string()
      .min(3)
      .max(CAPABILITY_APP_ID_MAX_LENGTH + 1 + 100)
      .regex(/^[a-z][a-z0-9-]*\.[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/),
    target: CloudResourceRefSchema.nullable(),
    refs: z.record(z.string(), CloudResourceRefSchema),
    input: z.unknown(),
  })
  .strict()
  .refine((call) => Object.hasOwn(call, "input"), { path: ["input"], message: "Input is required" });

/** A fixed target type and named, single additional targets, all declared by the same app. */
export type CapabilityTargetDefinition = {
  target?: string;
  refs?: Readonly<Record<string, string>>;
};

export { cloudResourceHref } from "./resource-href";

/** Authorized presentation returned as `data.view` by a canonical resource reader. */
export const CloudResourceReaderViewSchema = z
  .object({
    title: z.string().min(1).max(500),
    context: CloudResourceReferenceSchema.shape.context,
    status: CloudResourceReferenceSchema.shape.status,
    done: z.boolean().optional(),
    permission: z.enum(["read", "write", "admin"]),
    container: z
      .object({ ref: CloudResourceRefSchema, title: z.string().min(1).max(500) })
      .strict()
      .optional(),
  })
  .strict();
export type CloudResourceReaderView = z.infer<typeof CloudResourceReaderViewSchema>;

/** Concrete accounts, reusing the grant principal identities; never a group or wildcard. */
export const ResourcePrincipalSchema = z.discriminatedUnion("type", [
  AuthenticatedPrincipalSchema.options[0].strict(),
  AuthenticatedPrincipalSchema.options[2].strict(),
]);
export type ResourcePrincipal = z.infer<typeof ResourcePrincipalSchema>;
export const ResourceReadableInputSchema = z
  .object({
    id: CloudResourceRefSchema.shape.id,
    container: CloudResourceRefSchema.optional().describe("Expected current container; required for a contained type."),
    principals: z.array(ResourcePrincipalSchema).max(500).describe("Concrete accounts whose current resource readability is checked."),
  })
  .strict();
export type ResourceReadableInput = z.output<typeof ResourceReadableInputSchema>;
export const ResourceReadableDataSchema = z.object({ readable: z.array(ResourcePrincipalSchema).max(500) }).strict();
/** Bounded audience of current human resource managers, for app-owned background notifications. */
export const ResourceManagersInputSchema = z
  .object({
    id: CloudResourceRefSchema.shape.id,
    afterId: z.uuid().optional().describe("Exclusive last user UUID from the preceding page; results are ordered by UUID."),
    userId: z.uuid().optional().describe("Check only this recipient again immediately before delivery."),
    limit: z.number().int().min(1).max(50).default(50).describe("Maximum current human managers in this page."),
  })
  .strict();
export const ResourceManagersDataSchema = z.object({ userIds: z.array(z.uuid()).max(50) }).strict();

// Consumer permalinks may encode all 512 UTF-16 units of an id (up to 4,608 characters).
export const CloudResourceHrefSchema = z.string().min(1).max(8192).regex(CLOUD_PATH_PATTERN);

export const LinkedCloudResourceReferenceSchema = CloudResourceReferenceSchema.extend({
  href: z.union([CloudResourceHrefSchema, z.url({ protocol: /^https?$/ }).max(8192)]).optional(),
}).strict();

export const CapabilitySemanticLinkSchema = z
  .object({
    rel: z.enum(["open", "edit", "status", "preview", "download"]).describe("Semantic relationship; clients decide how to present it."),
    href: z
      .string()
      .min(1)
      .max(2048)
      .regex(CLOUD_PATH_PATTERN, "Capability links must be root-relative same-origin Cloud paths")
      .describe("Root-relative Cloud URL."),
    title: z.string().min(1).max(120).optional().describe("Optional human-readable link label."),
  })
  .strict();

/**
 * A result envelope's link. Only here may a reader add `frame`, its provider-owned PanelLayout route: data schemas
 * (Universal Search views, calendar and discussion sources) keep the links of earlier releases, so the manifests those
 * releases compiled keep their hashes.
 */
const CapabilityResultLinkSchema = CapabilitySemanticLinkSchema.extend({
  rel: z
    .enum([...CapabilitySemanticLinkSchema.shape.rel.options, "frame"])
    .describe("Semantic relationship; frame is a provider-owned PanelLayout route; clients decide how to present it."),
});

export type CapabilitySemanticLink = z.infer<typeof CapabilitySemanticLinkSchema>;
/** A result envelope's link: a semantic link, or a reader's `frame`. */
export type CapabilityResultLink = z.infer<typeof CapabilityResultLinkSchema>;

const CapabilityReviewDateTimeSchema = z.string().datetime({ offset: true });
const CapabilityReviewDateSchema = z.union([z.iso.date(), CapabilityReviewDateTimeSchema]);
const CapabilityActionReviewDetailSchema = z
  .object({
    label: z.string().min(1).max(120),
    value: z.string().max(10_000),
    display: z.enum(["inline", "block"]).optional(),
    format: z.enum(["date", "date-time", "markdown"]).optional(),
  })
  .strict()
  .superRefine((detail, context) => {
    if (detail.format === "markdown" && detail.display !== "block") {
      context.addIssue({ code: "custom", path: ["display"], message: "Markdown review details require block display" });
    }
    const schema =
      detail.format === "date" ? CapabilityReviewDateSchema : detail.format === "date-time" ? CapabilityReviewDateTimeSchema : null;
    if (schema?.safeParse(detail.value).success === false) {
      context.addIssue({
        code: "custom",
        path: ["value"],
        message:
          detail.format === "date" ? "Date review values must use YYYY-MM-DD or RFC 3339" : "Date-time review values must use RFC 3339",
      });
    }
  });

/** @deprecated the next major release replaces this shape; return CapabilityActionCallReview. */
export const CapabilityActionReviewSchema = z
  .object({
    message: z.string().min(1).max(1000).describe("Plain-text description of the concrete Action consequence."),
    details: z.array(CapabilityActionReviewDetailSchema).max(20).optional(),
    links: z.array(CapabilitySemanticLinkSchema).max(10).optional(),
    approvalScope: z.string().min(1).max(200).optional().describe("Opaque app-owned scope for a rememberable Action approval."),
  })
  .strict();

/** @deprecated the next major release replaces this shape; return CapabilityActionCallReview. */
export type CapabilityActionReview = z.infer<typeof CapabilityActionReviewSchema>;

/**
 * Why a call asks. If several reasons apply to one call, `review()` names `changes_access`: it is the only reason that no
 * setting of an agent replaces. A person may allow an agent to do everything else here alone, also to send and to delete.
 */
export const CAPABILITY_ASK_REASONS = [
  "sends",
  "deletes",
  "cannot_undo",
  "involves_people",
  "changes_access",
  "keeps_working",
  "sensitive",
  "app_asks",
] as const;
export type CapabilityAskReason = (typeof CAPABILITY_ASK_REASONS)[number];
export const CAPABILITY_REACHES = ["you", "draft", "shared"] as const;
export type CapabilityReach = (typeof CAPABILITY_REACHES)[number];
export const CAPABILITY_ACTION_OUTCOMES = ["running", "done", "rejected", "not_run", "unknown"] as const;
export type CapabilityActionOutcome = (typeof CAPABILITY_ACTION_OUTCOMES)[number];
export { CAPABILITY_MAX_REVIEW_BYTES, CAPABILITY_MAX_REVIEW_CONTENT_BYTES } from "./capability-limits";

import { CAPABILITY_MAX_REVIEW_BYTES, CAPABILITY_MAX_REVIEW_CONTENT_BYTES } from "./capability-limits";
/** Full review text and metadata, separate from the compact card and ordinary capability results. */

export const CAPABILITY_MAX_REVIEW_RESPONSE_BYTES = CAPABILITY_MAX_REVIEW_CONTENT_BYTES + CAPABILITY_MAX_REVIEW_BYTES + 11;
export const CapabilityActionPolicySchema = z.union([
  z.object({ silent: z.enum(CAPABILITY_REACHES), chat: z.literal("automatic").optional(), routines: z.literal(false).optional() }).strict(),
  z.object({ ask: z.enum(CAPABILITY_ASK_REASONS) }).strict(),
]);
export type CapabilityActionPolicy = z.infer<typeof CapabilityActionPolicySchema>;

const reviewLine = (max: number, min = 1, allowJoiner = false) =>
  z
    .string()
    .min(min)
    .max(max)
    .refine(
      (text) => !/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(allowJoiner ? text.replaceAll("\u200d", "") : text),
      "Contains unsafe characters",
    );
export const CapabilityPersonSchema = z
  .object({ name: reviewLine(200).optional(), address: reviewLine(320).optional(), userId: z.uuid().optional() })
  .strict()
  .refine((person) => person.name !== undefined || person.address !== undefined, "A person needs a name or address");
export type CapabilityPerson = z.infer<typeof CapabilityPersonSchema>;
const reviewTime = z.iso.datetime({ offset: true });
const reviewDay = z.iso.date();
const reviewIcon = z.string().regex(/^ti ti-[a-z0-9-]+$/);
export const CapabilitySlotSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("object"),
      title: reviewLine(200),
      ref: CloudResourceRefSchema.optional(),
      icon: reviewIcon.optional(),
      gone: z.literal(true).optional(),
    })
    .strict(),
  z
    .object({ kind: z.literal("place"), title: reviewLine(200), ref: CloudResourceRefSchema.optional(), icon: reviewIcon.optional() })
    .strict(),
  z
    .object({
      kind: z.literal("person"),
      people: z.array(CapabilityPersonSchema).min(1).max(20),
      total: z.number().int().min(1).max(100_000).optional(),
    })
    .strict()
    .refine((slot) => slot.total === undefined || slot.total >= slot.people.length, "total is smaller than people"),
  z
    .object({ kind: z.literal("time"), start: z.string(), end: z.string().optional(), format: z.enum(["date", "date-time"]) })
    .strict()
    .superRefine((slot, ctx) => {
      const schema = slot.format === "date" ? reviewDay : reviewTime;
      for (const key of ["start", "end"] as const)
        if (slot[key] !== undefined && !schema.safeParse(slot[key]).success)
          ctx.addIssue({ code: "custom", path: [key], message: "Invalid date or time" });
      if (slot.end && (slot.format === "date" ? slot.end < slot.start : Date.parse(slot.end) < Date.parse(slot.start)))
        ctx.addIssue({ code: "custom", path: ["end"], message: "end precedes start" });
    }),
  z
    .object({
      kind: z.literal("count"),
      value: z.number().int().min(0).max(1_000_000_000),
      noun: z
        .object({
          zero: reviewLine(40).optional(),
          one: reviewLine(40).optional(),
          two: reviewLine(40).optional(),
          few: reviewLine(40).optional(),
          many: reviewLine(40).optional(),
          other: reviewLine(40),
        })
        .strict(),
    })
    .strict(),
  z.object({ kind: z.literal("text"), value: reviewLine(200, 1, true) }).strict(),
]);
export type CapabilitySlot = z.infer<typeof CapabilitySlotSchema>;
const reviewSlots = z
  .record(z.string().regex(/^[a-z][A-Za-z0-9]{0,31}$/), CapabilitySlotSchema)
  .refine((slots) => Object.keys(slots).length <= 6, "At most 6 slots");
const reviewTemplate = reviewLine(200).refine(
  (text) => !/[{}]/.test(text.replace(/\{[a-z][A-Za-z0-9]{0,31}\}/g, "")),
  "Invalid placeholder",
);
/** Context-free sentence rules, also used for consequence and rule sentences. */
export const capabilitySentenceIssues = (
  text: string,
  slots: Readonly<Record<string, CapabilitySlot>>,
  complete = true,
  chips = true,
): string[] => {
  const names = [...text.matchAll(/\{([a-z][A-Za-z0-9]{0,31})\}/g)].map((match) => match[1]!);
  const issues: string[] = [];
  if (/[{}]/.test(text.replace(/\{[a-z][A-Za-z0-9]{0,31}\}/g, ""))) issues.push("Invalid placeholder");
  for (const name of names) if (!Object.hasOwn(slots, name)) issues.push(`Unknown slot ${name}`);
  if (complete) for (const name of Object.keys(slots)) if (!names.includes(name)) issues.push(`Missing slot ${name}`);
  if (
    chips &&
    names.filter((name) => {
      const slot = Object.hasOwn(slots, name) ? slots[name] : undefined;
      return slot && slot.kind !== "text" && slot.kind !== "count";
    }).length > 3
  )
    issues.push("At most 3 chip slots");
  return issues;
};
const sentenceShape = { text: reviewTemplate, slots: reviewSlots.readonly().optional() };
const sentenceRefinement = (sentence: { text: string; slots?: Readonly<Record<string, CapabilitySlot>> }, ctx: z.RefinementCtx) => {
  for (const message of capabilitySentenceIssues(sentence.text, sentence.slots ?? {})) ctx.addIssue({ code: "custom", message });
};
export const CapabilitySentenceSchema = z.object(sentenceShape).strict().superRefine(sentenceRefinement);
export type CapabilitySentence = z.infer<typeof CapabilitySentenceSchema>;
export const CapabilityConsequenceSchema = z
  .object({ ...sentenceShape, mark: z.enum(["added", "removed"]).optional() })
  .strict()
  .superRefine(sentenceRefinement);
export type CapabilityConsequence = z.infer<typeof CapabilityConsequenceSchema>;
/** Cloud supplies this after storing a review. It is a locator, never an authorization token. */
export const CapabilityReviewContentRefSchema = /* @__PURE__ */ (() =>
  z
    .object({
      href: z
        .string()
        .regex(
          /^\/api\/approvals\/(?:[a-fA-F0-9-]{36}\/content|conversations\/[a-fA-F0-9-]{36}\/turns\/[a-fA-F0-9-]{36}\/reviews\/(?!\.{1,2}$)(?:[A-Za-z0-9_!~*'().-]|%[A-Fa-f0-9]{2})+)$/,
        )
        .max(2048),
      digest: z.string().regex(/^[a-f0-9]{64}$/),
    })
    .strict())();
export type CapabilityReviewContentRef = z.infer<typeof CapabilityReviewContentRefSchema>;
export const CapabilityActionCallReviewSchema = /* @__PURE__ */ (() =>
  z
    .object({
      locale: z.string(),
      sentence: z
        .object({
          action: reviewTemplate,
          running: reviewTemplate,
          done: reviewTemplate,
          confirm: reviewTemplate,
          decline: reviewTemplate,
          rejected: reviewTemplate.optional(),
          notRun: reviewTemplate.optional(),
          short: reviewTemplate.refine((text) => text.length <= 60, "short exceeds 60 characters").optional(),
        })
        .strict(),
      slots: reviewSlots.readonly(),
      view: ViewSchema.optional(),
      consequences: z.array(CapabilityConsequenceSchema).max(6).optional(),
      ask: z.enum(CAPABILITY_ASK_REASONS).optional(),
      reach: z.enum(CAPABILITY_REACHES).optional(),
      effects: z.number().int().min(1).max(1000).optional(),
      check: z
        .object({ query: CapabilityLocalIdSchema, input: z.record(z.string(), z.unknown()) })
        .strict()
        .optional(),
      scope: z.string().min(1).max(200).optional(),
      links: z.array(CapabilitySemanticLinkSchema).max(10).optional(),
    })
    .strict()
    .superRefine((review, ctx) => {
      for (const [form, text] of Object.entries(review.sentence)) {
        if (text === undefined) continue;
        const complete = form === "action" || form === "running" || form === "done";
        for (const message of capabilitySentenceIssues(text, review.slots, complete, form === "action"))
          ctx.addIssue({ code: "custom", path: ["sentence", form], message });
        if ((form === "confirm" || form === "decline") && [...text.matchAll(/\{[a-z][A-Za-z0-9]{0,31}\}/g)].length > 1)
          ctx.addIssue({ code: "custom", path: ["sentence", form], message: "Buttons name at most one slot" });
      }
    }))();
export type CapabilityActionCallReview = z.infer<typeof CapabilityActionCallReviewSchema>;
export type CapabilityActionReviewData = CapabilityActionCallReview | CapabilityActionReview;
export const CapabilityActionReviewDataSchema = /* @__PURE__ */ (() =>
  z.unknown().transform((value, ctx) => {
    const schema =
      value !== null && typeof value === "object" && Object.hasOwn(value, "sentence")
        ? CapabilityActionCallReviewSchema
        : CapabilityActionReviewSchema;
    const parsed = schema.safeParse(value);
    if (parsed.success) return parsed.data;
    for (const issue of parsed.error.issues) ctx.addIssue({ code: "custom", path: issue.path, message: issue.message });
    return z.NEVER;
  }))();
/** Compact Cloud presentation. Providers return the strict review above, never a client-supplied content locator. */
export type CapabilityActionReviewPresentation =
  | CapabilityActionReview
  | (CapabilityActionCallReview & {
      contentRef?: CapabilityReviewContentRef;
      draft?: { editable: boolean; fields: string[] };
      incomplete?: boolean;
    });
/**
 * A bound view as Cloud presents it. Published JSON schemas (the approvals API) describe it as an object, because the
 * chart rules inside transform values; Zod readers still check it completely and keep the value as Cloud sent it.
 */
export const PresentedViewSchema = /* @__PURE__ */ (() =>
  z.record(z.string(), z.unknown()).superRefine((value, ctx) => {
    const parsed = BoundViewSchema.safeParse(value);
    if (!parsed.success)
      for (const issue of parsed.error.issues) ctx.addIssue({ code: "custom", path: issue.path, message: issue.message });
  }) as unknown as z.ZodType<z.output<typeof BoundViewSchema>>)();

export const CapabilityActionReviewPresentationSchema: z.ZodType<CapabilityActionReviewPresentation> = /* @__PURE__ */ (() =>
  z.union([
    CapabilityActionCallReviewSchema.safeExtend({
      view: PresentedViewSchema.optional(),
      contentRef: CapabilityReviewContentRefSchema.optional(),
      draft: z.strictObject({ editable: z.boolean(), fields: z.array(z.string()) }).optional(),
      incomplete: z.boolean().optional(),
    }),
    CapabilityActionReviewSchema,
  ]))();

export const CapabilityActionReceiptSchema = z
  .object({ ...sentenceShape })
  .strict()
  .superRefine(sentenceRefinement);
export type CapabilityActionReceipt = z.infer<typeof CapabilityActionReceiptSchema>;
export const CapabilityActionCheckSchema = z
  .object({ outcome: z.enum(["done", "not_done", "pending"]), receipt: CapabilityActionReceiptSchema.optional() })
  .strict();
export type CapabilityActionCheck = z.infer<typeof CapabilityActionCheckSchema>;

export const CapabilityPageSchema = z.discriminatedUnion("hasMore", [
  z
    .object({
      hasMore: z.literal(true).describe("Another page is available."),
      nextCursor: z.string().min(1).max(2048).describe("Opaque cursor for the next page."),
    })
    .strict(),
  z
    .object({
      hasMore: z.literal(false).describe("This is the final page."),
    })
    .strict(),
]);

export type CapabilityPage = z.infer<typeof CapabilityPageSchema>;

export const capabilityPage = (nextCursor?: string | null): CapabilityPage =>
  nextCursor === undefined || nextCursor === null ? { hasMore: false } : { hasMore: true, nextCursor };

/** Resolve literal own JSON properties; unsafe paths and accessors never run. */
export const capabilityDataAtPath = (data: unknown, path: readonly string[]): unknown => {
  try {
    return blockDataAtPath(data, path);
  } catch {
    return undefined;
  }
};

/** What a dashboard tile says besides the view: its own title and sign instead of the Query's and app's, and a short line. */
const CapabilityWidgetAnswerSchema = z.object({
  title: z.string().trim().min(1).max(80).optional(),
  note: z.string().trim().min(1).max(120).optional(),
  icon: z
    .string()
    .max(120)
    .regex(/^ti ti-[a-z0-9]+(?:-[a-z0-9]+)*$/)
    .optional(),
});
export type CapabilityWidgetAnswer = z.infer<typeof CapabilityWidgetAnswerSchema>;

export type CapabilityResult<T> = {
  data: T;
  stream?: CapabilityStream;
  /** Provider-authored, user-facing summary of the successful result. Render as escaped plain text. */
  summary?: string;
  receipt?: CapabilityActionReceipt;
  refs?: CloudResourceReference[];
  page?: CapabilityPage;
  links?: CapabilityResultLink[];
  view?: BlockView;
  /** Only for a dashboard tile; every other caller's result leaves it out. */
  widget?: CapabilityWidgetAnswer;
};

// Published JSON schemas (Core's result check, each MCP tool's outputSchema) describe a receipt as an opaque object,
// so they stay as small as before receipts existed; Core then checks it with the shared receipt rules. Zod readers
// (the producer, stream results, consumers) keep the full receipt shape.
const resultSchema = <T extends z.ZodType>(
  data: T,
  options: { consumer?: boolean; opaqueReceipt: boolean },
): z.ZodType<CapabilityResult<z.output<T>>> =>
  z.preprocess(
    (value, context) => {
      if (value && typeof value === "object" && Object.getOwnPropertyDescriptor(value, "view") !== undefined) {
        try {
          assertViewData(value);
        } catch {
          context.addIssue({ code: "custom", message: "Invalid capability block data" });
          return z.NEVER;
        }
      }
      return value;
    },
    z
      .object({
        data,
        stream: CapabilityStreamSchema.optional(),
        summary: z.string().trim().min(1).max(500).optional(),
        refs: z
          .array(options.consumer ? LinkedCloudResourceReferenceSchema.strip() : CloudResourceReferenceSchema)
          .max(100)
          .optional(),
        page: CapabilityPageSchema.optional(),
        links: z.array(CapabilityResultLinkSchema).max(20).optional(),
        receipt: options.opaqueReceipt
          ? z.record(z.string(), z.unknown()).optional()
          : options.consumer
            ? CapabilityActionReceiptSchema.optional().catch(undefined)
            : CapabilityActionReceiptSchema.optional(),
        view: options.opaqueReceipt ? z.record(z.string(), z.unknown()).optional() : ViewSchema.optional(),
        widget: options.opaqueReceipt
          ? z.record(z.string(), z.unknown()).optional()
          : options.consumer
            ? CapabilityWidgetAnswerSchema.optional()
            : CapabilityWidgetAnswerSchema.strict().optional(),
      })
      .strict()
      .superRefine((result, context) => {
        if (!options.opaqueReceipt && result.view) {
          try {
            checkViewBinding(result.view, capabilityDataAtPath(result, ["data"]));
          } catch {
            context.addIssue({ code: "custom", path: ["view"], message: "Invalid capability block view" });
          }
        }
      }),
  ) as unknown as z.ZodType<CapabilityResult<z.output<T>>>;

export const capabilityResultSchema = <T extends z.ZodType>(
  data: T,
  options?: { consumer?: boolean },
): z.ZodType<CapabilityResult<z.output<T>>> => resultSchema(data, { consumer: options?.consumer, opaqueReceipt: false });

export const capabilityResultJsonSchema = (
  dataSchema: Record<string, unknown>,
  options?: { consumer?: boolean },
): Record<string, unknown> =>
  z.toJSONSchema(resultSchema(z.fromJSONSchema(structuredClone(dataSchema)), { consumer: options?.consumer, opaqueReceipt: true }), {
    io: "output",
  }) as Record<string, unknown>;

export const CapabilityErrorSchema = z
  .object({
    code: z.string().min(1).max(100),
    message: z.string().min(1).max(1000),
    details: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export const CAPABILITY_ERROR_STATUSES = [
  400, 401, 403, 404, 405, 406, 408, 409, 410, 412, 413, 415, 416, 421, 422, 429, 499, 500, 501, 502, 503, 504,
] as const;
export type CapabilityErrorStatus = (typeof CAPABILITY_ERROR_STATUSES)[number];
export type CapabilityError = {
  code: string;
  message: string;
  status: CapabilityErrorStatus;
  details?: Record<string, unknown>;
};
export type CapabilityInvocationResult<T> = { ok: true; data: CapabilityResult<T> } | { ok: false; error: CapabilityError };
export type CapabilityActionReviewResult = { ok: true; data: CapabilityActionReviewData } | { ok: false; error: CapabilityError };

/**
 * One labelled fact of a result. A `date` or `date-time` value is a machine date that the reader formats in their
 * locale and time zone; the first one also appears as a short date on the result's row.
 */
export const CloudResourceMetadataSchema = z
  .object({
    label: z.string().min(1).max(120),
    value: z.string().max(1000),
    format: z.enum(["date", "date-time"]).optional().describe("date: YYYY-MM-DD or RFC 3339; date-time: RFC 3339 with offset."),
  })
  .strict()
  .superRefine((entry, context) => {
    const schema =
      entry.format === "date" ? CapabilityReviewDateSchema : entry.format === "date-time" ? CapabilityReviewDateTimeSchema : null;
    if (schema?.safeParse(entry.value).success === false)
      context.addIssue({ code: "custom", path: ["value"], message: "Invalid date or time" });
  });

export type CloudResourceMetadata = z.infer<typeof CloudResourceMetadataSchema>;

/** At most this many Actions stand beside one search result. */
export const CLOUD_RESOURCE_ACTIONS_MAX = 3;

/**
 * One of the app's own Actions on a resource it lists, such as "Antworten" on a message: the resource is the Action's
 * target, `input` its input without the target. A search shows it beside the result's preview and runs it as the person
 * through the normal Action pipeline; its policy decides whether Cloud asks first.
 */
export const CloudResourceActionSchema = z
  .object({
    action: CapabilityLocalIdSchema.describe("An own Action whose target is the result's type."),
    input: z.record(z.string(), z.unknown()).describe("Its input; the result is the target."),
    label: z.string().trim().min(1).max(40).optional().describe("Short words in the caller's locale; the Action's title by default."),
    icon: z
      .string()
      .regex(/^ti ti-[a-z0-9-]+$/)
      .optional(),
    primary: z.boolean().optional().describe("The main Action, which Mod+Enter runs; one at most."),
  })
  .strict();

export type CloudResourceAction = z.infer<typeof CloudResourceActionSchema>;

export const CloudResourceViewSchema = z
  .object({
    ref: CloudResourceRefSchema.describe("Stable identity of the result."),
    title: z.string().min(1).max(500).describe("Primary result label."),
    group: z.string().min(1).max(120).optional().describe("Localized result group within this app, such as At places."),
    tag: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[^\s#]+$/)
      .optional()
      .describe("This row's canonical search tag, including in mixed-type lookups."),
    preview: z.string().max(2000).optional().describe("Short plain-text result preview."),
    icon: z.string().min(1).max(120).optional().describe("Optional presentation icon."),
    context: CloudResourceReferenceSchema.shape.context,
    status: CloudResourceReferenceSchema.shape.status,
    location: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .regex(/^[^\n\r]*$/, "One line")
      .optional()
      .describe("Where the resource lives, as the caller sees it, without a date: a mailbox, a base, a folder path."),
    priority: z.number().int().min(0).max(9).optional().describe("App-local relevance hint from zero to nine."),
    metadata: z.array(CloudResourceMetadataSchema).max(20).optional().describe("Small structured metadata shown with the result."),
    links: z.array(CapabilitySemanticLinkSchema).min(1).max(10).describe("Semantic links for the resource."),
    actions: z
      .array(CloudResourceActionSchema)
      .max(CLOUD_RESOURCE_ACTIONS_MAX)
      .refine((actions) => actions.filter((action) => action.primary).length <= 1, "At most one Action is primary")
      .optional()
      .describe("Up to three of the app's own Actions on the resource, shown beside its search preview."),
  })
  .strict();

export type CloudResourceView = z.infer<typeof CloudResourceViewSchema>;

/** Known resources one lookup may describe at once: the 20 references Core keeps per person as recently opened. */
export const UNIVERSAL_SEARCH_LOOKUP_MAX = 20;

export const UniversalSearchInputSchema = z
  .object({
    query: z.string().max(500).describe("User-entered search text. Empty text is allowed when a facet narrows the query."),
    tags: z.array(z.string().min(1).max(64)).max(20).describe("Canonical search facets supported by this query."),
    scope: CloudResourceRefSchema.optional().describe(
      "Optional resource containing the search results; must be an explicitly supported scope type.",
    ),
    limit: z.number().int().min(1).max(100).describe("Maximum number of results to return."),
    refs: z
      .array(CloudResourceRefSchema)
      .min(1)
      .max(UNIVERSAL_SEARCH_LOOKUP_MAX)
      .optional()
      .describe(
        "Only for a Query that declares lookup: up to 20 of this app's resources to describe instead of searching. Gone or unreadable ones are left out.",
      ),
  })
  .strict();

export type UniversalSearchInput = z.infer<typeof UniversalSearchInputSchema>;

export const UniversalSearchDataSchema = z.array(CloudResourceViewSchema).max(100);
export type UniversalSearchData = z.infer<typeof UniversalSearchDataSchema>;

export const CapabilitySearchTagManifestSchema = z
  .object({
    tag: z.string().min(1).max(64),
    title: z.string().min(1).max(120),
    description: z.string().min(1).max(500),
    aliases: z.array(z.string().min(1).max(64)).max(20).optional(),
  })
  .strict();

export const CapabilityAppIdSchema = z
  .string()
  .min(1)
  .max(CAPABILITY_APP_ID_MAX_LENGTH)
  .regex(/^[a-z][a-z0-9-]*$/);

export const cloudResourceRefAppId = (ref: CloudResourceRef): string => ref.type.slice(0, ref.type.indexOf("."));

/** Resolves a resource reference against one current, validated app manifest. */
export const resolveCapabilityResourceReader = (manifest: CapabilityManifest, ref: CloudResourceRef): CapabilityQueryManifest | null => {
  if (cloudResourceRefAppId(ref) !== manifest.appId) return null;
  const prefix = `${manifest.appId}.`;
  const type = manifest.types.find((candidate) => candidate.localId === ref.type.slice(prefix.length));
  if (!type?.reader) return null;
  return manifest.queries.find((candidate) => candidate.localId === type.reader) ?? null;
};
