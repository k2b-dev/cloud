import { CodeSdkExportNameSchema } from "./code-sdk-names";
import {
  CapabilityQualifiedIdSchema,
  type CloudResourceRef,
  type CloudResourceReference,
  CloudResourceReferenceSchema,
  CloudResourceRefSchema,
} from "./resource-reference";

export {
  CAPABILITY_QUALIFIED_ID_MAX_LENGTH,
  CapabilityQualifiedIdSchema,
  CLOUD_RESOURCE_ID_MAX_LENGTH,
  type CloudResourceRef,
  type CloudResourceReference,
  CloudResourceReferenceSchema,
  CloudResourceRefSchema,
} from "./resource-reference";

import {
  type CapabilityStream,
  type CapabilityStreamDefinition,
  CapabilityStreamPolicySchema,
  CapabilityStreamSchema,
} from "./capability-streams";
import type { CapabilityCodeDefinition } from "./code-owner";
import { CapabilityCodeManifestSchema } from "./code-owner";
import { RESOURCE_PAGE_MAX_LENGTH, RESOURCE_PAGES_PER_TYPE, resourcePageIssue } from "./resource-pages";

export * from "./capability-streams";

import { z } from "zod";
import { assertViewData, BoundViewSchema, checkViewBinding, ViewSchema } from "#block-view-schema";
import { CapabilityWidgetManifestSchema } from "#capability-widget-manifest";
import { blockDataAtPath } from "../blocks/path";
import type { BlockView } from "../blocks/schema";
import type { RequestAuthority } from "../server/middleware/auth";
import type { AppEventDefinition, AppEventSubscriptionDefinition } from "./app-events";
import { CommandPathSchema } from "./commands";
import { type PlatformPermission, PlatformPermissionSchema } from "./outgoing-mail";
import type { AccessSubject, RequestActor, User } from "./shared";
import { AuthenticatedPrincipalSchema } from "./shared";
import type { DashboardWidgetSize } from "./widget-limits";

export const CAPABILITY_PROTOCOL_VERSION = 2 as const;
/** Dashboard tile size transported by Core as invocation metadata, outside the Query input. */
export const CAPABILITY_WIDGET_SIZE_HEADER = "x-cloud-widget-size";
export const CAPABILITY_MAX_REQUEST_BYTES = 256 * 1024;
export { CAPABILITY_MAX_RESULT_BYTES } from "./capability-limits";
export const CAPABILITY_MAX_CATALOG_BYTES = 2 * 1024 * 1024;
export const CAPABILITY_APP_ID_MAX_LENGTH = 80;

export const CAPABILITY_FRAMEWORK_ERROR_CODES = {
  appUnavailable: "APP_UNAVAILABLE",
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
  z.object({ silent: z.enum(CAPABILITY_REACHES), routines: z.literal(false).optional() }).strict(),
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
        "Only for a Query that declares lookup: up to 20 of this app's resources to describe instead of searching; gone or unreadable ones are left out.",
      ),
  })
  .strict();

export type UniversalSearchInput = z.infer<typeof UniversalSearchInputSchema>;

export const UniversalSearchDataSchema = z.array(CloudResourceViewSchema).max(100);
export type UniversalSearchData = z.infer<typeof UniversalSearchDataSchema>;

export type CapabilityExecutionContext = {
  /** Dashboard tile metadata, present only for widget invocations. */
  widget?: { size: DashboardWidgetSize };
  /** One read-only cross-app dependency under this invocation, through Core. */
  query?: <T extends z.ZodType>(
    invocation: CapabilityInvocationBody & { appId: string; capabilityId: string; signal?: AbortSignal },
    dataSchema: T,
  ) => Promise<import("../capabilities/types").CapabilityClientResult<z.output<T>>>;
  /**
   * Resolved request authority, supplied by the framework for execution, review
   * and streams. Optional for existing in-process callers; authority-aware
   * services fail closed when it is absent. Preserve its credential limits.
   */
  authority?: RequestAuthority;
  actor: RequestActor;
  accessSubject: AccessSubject;
  user: User | null;
  /** Validated resource named by the operation's target declaration; absent for app-wide calls. */
  target?: CloudResourceRef;
  /** Validated additional targets. These references grant no authority. */
  refs?: Readonly<Record<string, CloudResourceRef>>;
  idempotencyKey?: string;
  /**
   * Canonical BCP 47 locale of the originating request, transported as
   * invocation metadata (never inside the input schema or auth token). Use it
   * for human-facing formatting or `@k2b/stdlib` message catalogs; stable
   * error codes and data must not depend on it.
   */
  locale: string;
  /**
   * Correlation id of the originating Cloud request. Write it into the app's
   * own audit rows so a capability execution record and the app's domain trail
   * can be joined without sharing payloads.
   */
  requestId: string;
  /** Cloud surface that invoked this capability. */
  origin: CapabilityOrigin;
  /** Framework-derived visible provenance; absent only in manually constructed contexts. */
  via?: CapabilityVia;
  /** Caller cancellation or shared dispatch deadline; forward it to expensive work. */
  signal: AbortSignal;
};

/** Colours a consumer may give a resource type's icon, the same palette as `@k2b/ui` cards. */
export const CAPABILITY_RESOURCE_COLORS = ["blue", "emerald", "violet", "orange", "red", "amber", "zinc", "cyan", "rose"] as const;
export type CapabilityResourceColor = (typeof CAPABILITY_RESOURCE_COLORS)[number];

/** Final localized labels for a resource owner's credentialless Code account; never an owner title. */
export const CodeAccountTypeLabelsSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().min(1).max(500),
  })
  .strict();
export type CodeAccountTypeLabels = z.infer<typeof CodeAccountTypeLabelsSchema>;

export type CapabilityAssistantDefinition = {
  provider: string;
  tools: readonly string[];
  skills: readonly string[];
};

export const CapabilityAssistantSchema = z
  .object({
    provider: CapabilityLocalIdSchema,
    tools: z.array(CapabilityLocalIdSchema),
    skills: z.array(
      z
        .string()
        .min(1)
        .max(64)
        .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
    ),
  })
  .strict();

/** How a list counts resources of a type, as nouns in the presentation's base locale: `{ one: "mail", other: "mails" }`. */
export type CapabilityResourceTypeCount = { one: string; other: string };

export type CapabilityResourceTypeDefinition = {
  /** Additional context and fixed-target tools for a person's chat at this resource. */
  assistant?: CapabilityAssistantDefinition;
  codeAccount?: CodeAccountTypeLabels;
  title: string;
  description: string;
  /** The type's noun after a number, such as "3 mails"; translate it with `presentation.translations[locale].types`. */
  count?: CapabilityResourceTypeCount;
  icon?: string;
  /** One colour per kind of resource, so a card or list shows at a glance what it stands for. */
  color?: CapabilityResourceColor;
  reader?: string;
  /** Local type in the same application. Describes containment, never inherited authority. */
  container?: string;
  access?: {
    /** Enumerate a bounded page of human managers from current domain grants; never read resource content. */
    managers?: (
      input: z.output<typeof ResourceManagersInputSchema>,
      context: CapabilityAppExecutionContext,
    ) => readonly string[] | Promise<readonly string[]>;
    /** Return only readable input principals, using current grants and account status, never credential scopes. */
    readable?: (
      input: ResourceReadableInput,
      context: CapabilityAppExecutionContext,
    ) => readonly ResourcePrincipal[] | Promise<readonly ResourcePrincipal[]>;
  };
  /** Root-relative pages recognized when a person pastes a Cloud link. Requires a reader. */
  pages?: readonly string[];
};

export type CapabilitySearchTagDefinition = {
  tag: string;
  title: string;
  description: string;
  aliases?: readonly string[];
};

export type CapabilityUniversalSearchDefinition = {
  tags: readonly CapabilitySearchTagDefinition[];
  /** Local resource types whose contents this Query can search. */
  scopeTypes?: readonly string[];
  /**
   * The Query also answers `refs`: the same result view for known resources the caller may still read, such as the ones
   * a person opened recently. A resource that is gone or no longer readable is simply not in the answer.
   */
  lookup?: boolean;
};

export type CapabilitySchemaPresentation = Readonly<Record<string, string>>;

/**
 * @deprecated removed with the next major; return per-call CapabilityActionCallReview sentence forms.
 *
 * What one Action does, in words people read in approvals, receipts, and step rows. Each sentence is a
 * template: `{input.to}` inserts a field of the validated call input by its dotted schema path, and
 * `done` may also read the Action's result data with `{data.id}`. Cloud inserts values as escaped,
 * bounded plain text, formats fields with a `date` or `date-time` schema format for the reader, and
 * names an object by its email, address, or path before its display name. A sentence whose value is
 * missing falls back to the generic wording, so every sentence stays optional. A `done` sentence
 * replaces the result's runtime summary in the receipt.
 */
export type CapabilityActionSentences = {
  /** What will happen, as a short instruction: "Send email to {input.to}". */
  approval?: string;
  /** What happened after the Action ran: "Sent email to {input.to}". */
  done?: string;
  /** What did not happen because the person rejected it: "Did not send email to {input.to}". */
  rejected?: string;
  /** What did not happen because the turn ended first: "Email to {input.to} not sent". */
  notRun?: string;
};

/** Evidence-backed result wording. Only {target} is substituted, through the caller's resource reader. */
export type CapabilityActionResultForm = {
  text: string;
  targetType: string;
  kind: string;
  /** Plural past-tense label beside a separate confirmed-effect count; no target names or tokens. */
  countText?: string;
};

export type CapabilityOperationPresentationTranslation = {
  /** Past-tense result for one confirmed effect; targetType is an app-local Type. */
  result?: CapabilityActionResultForm;
  title?: string;
  description?: string;
  /** Human descriptions keyed by a stable dotted field path such as `filter.tags[]`. */
  input?: CapabilitySchemaPresentation;
  /** Human descriptions keyed by a stable dotted field path such as `items[].name`. */
  data?: CapabilitySchemaPresentation;
  /** Search-tag presentation keyed by the stable tag token. */
  searchTags?: Readonly<Record<string, { title?: string; description?: string }>>;
  /** Widget setting copy keyed by input field and stable enum value. */
  widget?: {
    /** Translated labels and text hints; values and resource types stay unchanged. */
    settings?: Record<
      string,
      {
        /** Setting label in this locale. */
        label?: string;
        /** Choice labels keyed by the declared enum values. */
        options?: Record<string, string>;
        /** Text hint in this locale. */
        placeholder?: string;
      }
    >;
  };
  /** Queries only: what the Query did, in this locale; see `CapabilityPresentationCatalog.doneTitles`. */
  doneTitle?: string;
  /** @deprecated removed with the next major; return per-call review forms. */
  sentences?: CapabilityActionSentences;
};

export type CapabilityPresentationTranslation = {
  events?: Readonly<Record<string, { title?: string; description?: string }>>;
  types?: Readonly<
    Record<string, { title?: string; description?: string; codeAccount?: CodeAccountTypeLabels; count?: CapabilityResourceTypeCount }>
  >;
  /** The file provider's `title` in this locale; only for a provider that declares a `title`. */
  fileProvider?: { title?: string };
  queries?: Readonly<Record<string, CapabilityOperationPresentationTranslation>>;
  actions?: Readonly<Record<string, CapabilityOperationPresentationTranslation>>;
  commands?: Readonly<
    Record<
      string,
      Pick<CapabilityOperationPresentationTranslation, "title" | "description" | "input"> & {
        /** Translated search words, with the same bounds as the base Command keywords. */
        keywords?: readonly string[];
      }
    >
  >;
};

export type CapabilityPresentationCatalog = {
  /** Base-locale result forms keyed by Action local ID. */
  results?: Readonly<Record<string, CapabilityActionResultForm>>;
  /** Locale of the complete Type, Query, Action, search-tag, and schema presentation. */
  baseLocale: string;
  /** @deprecated removed with the next major; return per-call review forms. */
  sentences?: Readonly<Record<string, CapabilityActionSentences>>;
  /**
   * What a finished Query did, keyed by its localId, as plain text in the base locale: "Searched mail" for
   * "Search mail". The chat names a finished step with it; a translation gives its own `doneTitle` beside its
   * `title`. Without one, the step reads "<title> · done" in the reader's language.
   */
  doneTitles?: Readonly<Record<string, string>>;
  /** Partial presentation overlays with exact -> ancestor -> base fallback. */
  translations: Readonly<Record<string, CapabilityPresentationTranslation>>;
};

/** App authority has no grant-bearing subject, user, nested exchange, or interactive credential. */
export type CapabilityAppExecutionContext = {
  actor: { kind: "app"; appId: string; keyId?: string };
  accessSubject: { type: "none" };
  user: null;
  authority?: never;
  query?: never;
  /** Validated resource named by the operation's target declaration; absent for app-wide calls. */
  target?: CloudResourceRef;
  /** Validated additional targets. These references grant no authority. */
  refs?: Readonly<Record<string, CloudResourceRef>>;
  idempotencyKey?: string;
  locale: string;
  requestId: string;
  origin: CapabilityOrigin;
  via?: CapabilityVia;
  signal: AbortSignal;
};

/** Explicit provider entry for calls paid for and authorized as the calling application. */
export type CapabilityAppHandler<Input extends z.ZodType, Data extends z.ZodType> = {
  permission: PlatformPermission;
  /** Only these applications may call, with app authority; people, Code and other apps get 403. */
  callers?: readonly string[];
  run: (
    input: z.output<Input>,
    context: CapabilityAppExecutionContext,
  ) => CapabilityInvocationResult<z.output<Data>> | Promise<CapabilityInvocationResult<z.output<Data>>>;
};

/** Dashboard presentation for an app-wide Query whose input supplies its tile settings. */
export type CapabilityWidgetDefinition = {
  /** Offered tile sizes; at least one, without duplicates. */
  sizes: readonly DashboardWidgetSize[];
  /** Initial tile size; defaults to the largest offered size. */
  defaultSize?: DashboardWidgetSize;
  /** Offer first in the gallery; defaults to false. */
  suggest?: boolean;
  /**
   * One base-locale label per input field; at most four optional or defaulted fields.
   * Only widget Queries allow optional or defaulted inputRefs; ordinary Queries require them without defaults.
   */
  settings?: Record<
    string,
    {
      /** Human label in the application's base locale. */
      label: string;
      /** Choice labels keyed by every enum value, with no extra keys. */
      options?: Record<string, string>;
      /** Optional hint for a text setting. */
      placeholder?: string;
    }
  >;
};

export type CapabilityQueryDefinition<
  Input extends z.ZodType = z.ZodType<any>,
  Data extends z.ZodType = z.ZodType<any>,
> = CapabilityTargetDefinition & {
  /**
   * Title-only projection of a resource reader for Code owner/target checks.
   * Required for Code owners and resource targets. Use the supplied read-only
   * transaction and return null for a deleted resource. The framework exposes
   * only this title to Core with account-bound authority, never reader data or
   * a person's authority. It also distinguishes deleted normalized targets from
   * access refusals before Code calls run.
   */
  codeResourceTitle?: (tx: import("bun").SQL, id: string) => string | null | Promise<string | null>;
  /**
   * Excludes this Query from all Code: the SDK omits it and the bridge refuses it. Use it for an app-wide form that
   * also exists as a targeted Query, so a Code page reads through the target that Cloud checks for its visitors.
   */
  code?: false;
  /**
   * Top-level string input fields that name a resource this Query reads, as `{ field: "localType" }`, for an app-wide
   * Query that takes the resource in its input rather than as a target. Code page hosting checks each named resource
   * for the visitor like a target (G1). It grants and checks nothing by itself; the Query still authorizes the caller.
   * Fields are required without defaults, except widget settings, which must be optional or have a default.
   */
  inputRefs?: Readonly<Record<string, string>>;
  /**
   * Meaning revision of this local ID, starting at 2. Raise it only when the ID is reused with a new meaning, never
   * for compatible changes. Before the app serves a raised revision, Cloud pauses every active mandate that names
   * this operation, and a person resumes it to approve the new meaning. A revision never goes down.
   */
  revision?: number;
  appOnly?: never;
  app?: CapabilityAppHandler<Input, Data>;
  title: string;
  description: string;
  input: Input;
  data: Data;
  openWorld: boolean;
  stream?: CapabilityStreamDefinition;
  universalSearch?: CapabilityUniversalSearchDefinition;
  /** Expose this app-wide Query as a dashboard widget; settings come from its input schema. */
  widget?: CapabilityWidgetDefinition;
  run: (
    input: z.output<Input>,
    context: CapabilityExecutionContext,
  ) => CapabilityInvocationResult<z.output<Data>> | Promise<CapabilityInvocationResult<z.output<Data>>>;
};

export type CapabilityIdempotencyPolicy = "none" | "required";
export type CapabilityActionApprovalPolicy = "rememberable" | "none";

export type CapabilityActionDefinition<
  Input extends z.ZodType = z.ZodType<any>,
  Data extends z.ZodType = z.ZodType<any>,
> = CapabilityTargetDefinition & {
  /** Excludes this Action from resource-owned Code; personal Code retains person authority. */
  code?: false;
  /** This Action cannot execute under any background mandate. */
  unattended?: false;
  /**
   * Meaning revision of this local ID, starting at 2. Raise it only when the ID is reused with a new meaning, never
   * for compatible changes. Before the app serves a raised revision, Cloud pauses every active mandate that names
   * this operation, and a person resumes it to approve the new meaning. A revision never goes down.
   */
  revision?: number;
  appOnly?: never;
  app?: CapabilityAppHandler<Input, Data>;
  title: string;
  description: string;
  input: Input;
  data: Data;
  destructive: boolean;
  openWorld: boolean;
  stream?: CapabilityStreamDefinition;
  idempotency: CapabilityIdempotencyPolicy;
  /** @deprecated removed with the next major; declare policy. */
  approval?: CapabilityActionApprovalPolicy;
  policy?: CapabilityActionPolicy;
  review?: (
    input: z.output<Input>,
    context: CapabilityExecutionContext,
  ) => CapabilityActionReviewResult | Promise<CapabilityActionReviewResult>;
  run: (
    input: z.output<Input>,
    context: CapabilityExecutionContext,
  ) => CapabilityInvocationResult<z.output<Data>> | Promise<CapabilityInvocationResult<z.output<Data>>>;
};

/** A declarative UI entry. Resolution never executes application code or writes domain data. */
export type CapabilityCommandDefinition = {
  title: string;
  description: string;
  icon?: string;
  keywords?: readonly string[];
  input: z.ZodType;
  path: string;
};

export const CapabilityCommandManifestSchema = z
  .object({
    localId: CapabilityLocalIdSchema,
    title: z.string().min(1).max(120),
    description: z.string().min(1).max(1000),
    icon: z.string().min(1).max(120).optional(),
    keywords: z.array(z.string().min(1).max(120)).max(30),
    inputSchema: z.record(z.string(), z.unknown()),
    path: CommandPathSchema,
  })
  .strict();
export type CapabilityCommandManifest = z.infer<typeof CapabilityCommandManifestSchema>;

type CapabilityDefinitionCatalog<T> = Readonly<Record<string, T>>;

/** Offers files to other apps: local IDs of the list Query, the read Query, and the optional save Action. */
export type CapabilityFileProviderDeclaration = {
  list: string;
  read: string;
  save?: string;
  /**
   * The source's name in file dialogs, such as "Scanner", up to 80 characters in the presentation's base locale;
   * translate it with `presentation.translations[locale].fileProvider.title`. Defaults to the application's name.
   */
  title?: string;
  /** The source's Tabler icon class in file dialogs, such as `ti ti-scan`. Defaults to the application's icon. */
  icon?: string;
};

export type CapabilityCalendarSourceDeclaration = { calendars: string; events: string; update?: string; move?: string; delete?: string };

/**
 * Makes the app an account source in Core: local IDs of its sign-in Actions and the pages that manage its accounts.
 * The Actions take app authority with permission `accounts:sign-in` and `callers: ["core"]`; see `accountSourceIssues`.
 */
export type CapabilityAccountSourceDeclaration = {
  /** The source's name for people, such as "FreeIPA", up to 80 characters. */
  title: string;
  signIn: { verify: string; changeExpired?: string };
  /** App path where a person manages their own account of this source; Core links it from the profile. */
  manageHref?: string;
  /** App path of an account's administration page; `{accountId}` is replaced with Core's account ID. */
  adminHref?: string;
};

export type CapabilityAppStatusDeclaration = { summary: string; detail: string; forget: string };

export type CapabilityDiscussionsDeclaration = { item: string; containers: string; activity?: string };

export type CapabilityDefinitions = {
  protocolVersion: typeof CAPABILITY_PROTOCOL_VERSION;
  /** Optional SDK module export; capability and event IDs keep the app ID. */
  sdkExportName?: string;
  presentation?: CapabilityPresentationCatalog;
  code?: CapabilityCodeDefinition;
  types?: CapabilityDefinitionCatalog<CapabilityResourceTypeDefinition>;
  queries?: CapabilityDefinitionCatalog<CapabilityQueryDefinition>;
  actions?: CapabilityDefinitionCatalog<CapabilityActionDefinition>;
  commands?: CapabilityDefinitionCatalog<CapabilityCommandDefinition>;
  fileProvider?: CapabilityFileProviderDeclaration;
  calendarSource?: CapabilityCalendarSourceDeclaration;
  accountSource?: CapabilityAccountSourceDeclaration;
  discussions?: CapabilityDiscussionsDeclaration;
  appStatus?: CapabilityAppStatusDeclaration;
  events?: CapabilityDefinitionCatalog<AppEventDefinition>;
  subscribes?: CapabilityDefinitionCatalog<AppEventSubscriptionDefinition>;
};

/**
 * Declares one app's public capability surface. Runtime compilation happens
 * in defineApp.start(), where the app id is available for namespacing.
 */
export function defineCapabilities<
  const Schemas extends Readonly<Record<string, z.ZodType>>,
  const Definitions extends Omit<CapabilityDefinitions, "subscribes">,
>(
  definitions: Definitions & { subscribes: { readonly [Key in keyof Schemas]: AppEventSubscriptionDefinition<Schemas[Key]> } },
): Definitions & { subscribes: { readonly [Key in keyof Schemas]: AppEventSubscriptionDefinition<Schemas[Key]> } };
export function defineCapabilities<const Definitions extends Omit<CapabilityDefinitions, "subscribes">>(
  definitions: Definitions & { subscribes?: never },
): Definitions;
export function defineCapabilities<const Definitions extends CapabilityDefinitions>(definitions: Definitions): Definitions;
export function defineCapabilities(definitions: CapabilityDefinitions): CapabilityDefinitions {
  return definitions;
}

export const CapabilityResourceTypeManifestSchema = z
  .object({
    assistant: CapabilityAssistantSchema.optional(),
    codeAccount: CodeAccountTypeLabelsSchema.optional(),
    localId: CapabilityLocalIdSchema,
    title: z.string().min(1).max(120),
    description: z.string().min(1).max(500),
    count: z
      .object({ one: z.string().min(1).max(60), other: z.string().min(1).max(60) })
      .strict()
      .optional(),
    icon: z.string().min(1).max(120).optional(),
    color: z.enum(CAPABILITY_RESOURCE_COLORS).optional(),
    reader: CapabilityLocalIdSchema.optional(),
  })
  .strict();

export const CapabilitySearchTagManifestSchema = z
  .object({
    tag: z.string().min(1).max(64),
    title: z.string().min(1).max(120),
    description: z.string().min(1).max(500),
    aliases: z.array(z.string().min(1).max(64)).max(20).optional(),
  })
  .strict();

/** `app.callers`: 1 to 16 application IDs. */
export const CapabilityAppCallersSchema = z
  .array(
    z
      .string()
      .min(1)
      .max(CAPABILITY_APP_ID_MAX_LENGTH)
      .regex(/^[a-z][a-z0-9-]*$/),
  )
  .min(1)
  .max(16);

/** An operation's meaning revision; 1 is implicit, so a declared revision starts at 2. */
export const CapabilityRevisionSchema = z.number().int().min(2).max(1000);

const CapabilityOperationManifestBaseSchema = z
  .object({
    localId: CapabilityLocalIdSchema,
    title: z.string().min(1).max(120),
    description: z.string().min(1).max(1000),
    target: CapabilityLocalIdSchema.optional(),
    refs: z.record(z.string().min(1).max(100), CapabilityLocalIdSchema).optional(),
    inputSchema: z.record(z.string(), z.unknown()),
    dataSchema: z.record(z.string(), z.unknown()),
    stream: CapabilityStreamPolicySchema.optional(),
    appPermission: PlatformPermissionSchema.optional(),
    // Only these applications may call with app authority; nobody else may call at all.
    appCallers: CapabilityAppCallersSchema.optional(),
    /** Absent means 1. A higher revision marks a new meaning of this local ID; see the definition's `revision`. */
    revision: CapabilityRevisionSchema.optional(),
    schemaHash: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();

export type { CapabilityWidgetManifest } from "./capability-widget-manifest";
export const CapabilityQueryManifestSchema = CapabilityOperationManifestBaseSchema.extend({
  code: z.literal(false).optional(),
  inputRefs: z.record(z.string().min(1).max(100), CapabilityLocalIdSchema).optional(),
  appOnly: z.literal(true).optional(),
  openWorld: z.boolean(),
  /** Dashboard metadata for this Query; absent for ordinary Queries. */
  widget: CapabilityWidgetManifestSchema.optional(),
  universalSearch: z
    .object({
      tags: z.array(CapabilitySearchTagManifestSchema).max(100),
      scopeTypes: z.array(CapabilityLocalIdSchema).max(100).optional(),
      lookup: z.literal(true).optional(),
    })
    .strict()
    .optional(),
}).strict();

export const CapabilityActionManifestSchema = CapabilityOperationManifestBaseSchema.extend({
  code: z.literal(false).optional(),
  unattended: z.literal(false).optional(),
  destructive: z.boolean(),
  openWorld: z.boolean(),
  idempotency: z.enum(["none", "required"]),
  approval: z.enum(["rememberable", "none"]).optional(),
  review: z.literal(true).optional(),
}).strict();

export const CapabilityAppIdSchema = z
  .string()
  .min(1)
  .max(CAPABILITY_APP_ID_MAX_LENGTH)
  .regex(/^[a-z][a-z0-9-]*$/);

const MAX_MANIFEST_ENTRIES = 200;

export const CapabilityFileProviderManifestSchema = z
  .object({
    list: CapabilityLocalIdSchema,
    read: CapabilityLocalIdSchema,
    save: CapabilityLocalIdSchema.optional(),
    title: z.string().trim().min(1).max(80).optional(),
    icon: z.string().min(1).max(120).optional(),
  })
  .strict();

export const CapabilityCalendarSourceManifestSchema = z
  .object({
    calendars: CapabilityLocalIdSchema,
    events: CapabilityLocalIdSchema,
    update: CapabilityLocalIdSchema.optional(),
    move: CapabilityLocalIdSchema.optional(),
    delete: CapabilityLocalIdSchema.optional(),
  })
  .strict();

const accountSourcePath = z
  .string()
  .max(300)
  .regex(/^\/(?!\/)[^\s?#]*$/, "Expected an app path such as /app/source/me");
export const CapabilityAccountSourceManifestSchema = z
  .object({
    title: z.string().trim().min(1).max(80),
    signIn: z.object({ verify: CapabilityLocalIdSchema, changeExpired: CapabilityLocalIdSchema.optional() }).strict(),
    manageHref: accountSourcePath.refine((path) => !path.includes("{"), "manageHref has no placeholders").optional(),
    adminHref: accountSourcePath
      .refine((path) => path.replaceAll("{accountId}", "").match(/[{}]/) === null, "adminHref supports only {accountId}")
      .optional(),
  })
  .strict();

export const CapabilityEventManifestSchema = z
  .object({
    localId: CapabilityLocalIdSchema,
    version: z.number().int().positive(),
    title: z.string().trim().min(1).max(120),
    description: z.string().trim().min(1).max(1000),
    subject: CapabilityLocalIdSchema,
    place: CapabilityLocalIdSchema.optional(),
    dataSchema: z.record(z.string(), z.unknown()),
    schemaHash: z.string().regex(/^[a-f0-9]{64}$/),
    automation: z.literal(false).optional(),
    catchup: CapabilityLocalIdSchema.optional(),
  })
  .strict();
export type CapabilityEventManifest = z.infer<typeof CapabilityEventManifestSchema>;

export const CapabilitySubscriptionManifestSchema = z
  .object({
    type: CapabilityQualifiedIdSchema,
    version: z.number().int().positive(),
    dataSchema: z.record(z.string(), z.unknown()),
    schemaHash: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
export type CapabilitySubscriptionManifest = z.infer<typeof CapabilitySubscriptionManifestSchema>;
export const CapabilityResourcePageManifestSchema = z
  .object({
    type: CapabilityLocalIdSchema,
    path: z
      .string()
      .min(1)
      .max(RESOURCE_PAGE_MAX_LENGTH)
      .refine((path) => !resourcePageIssue(path), "Invalid resource page pattern"),
  })
  .strict();

export const CapabilityAppStatusManifestSchema = z
  .object({
    summary: CapabilityLocalIdSchema,
    detail: CapabilityLocalIdSchema,
    forget: CapabilityLocalIdSchema,
  })
  .strict();

export const CapabilityDiscussionsManifestSchema = z
  .object({
    item: CapabilityLocalIdSchema,
    containers: CapabilityLocalIdSchema,
    activity: CapabilityLocalIdSchema.optional(),
  })
  .strict();
export const CapabilityResourceTypeModelSchema = z
  .object({
    type: CapabilityLocalIdSchema,
    container: CapabilityLocalIdSchema.optional(),
    view: z.literal(true).optional(),
    /** Availability claim, retained in person catalogs even though the generated query is hidden. */
    readable: z.literal(true).optional(),
  })
  .strict();
export type CapabilityResourceTypeModel = z.infer<typeof CapabilityResourceTypeModelSchema>;

/** Keeps the sent entries this release reads completely. */
const readEntries = <T extends z.ZodType>(values: unknown, entry: T): z.output<T>[] | null => {
  // Not a bounded list: leave the value to the manifest schema, which rejects it.
  if (!Array.isArray(values) || values.length > MAX_MANIFEST_ENTRIES) return null;
  return values.flatMap((value) => {
    const parsed = entry.safeParse(value);
    return parsed.success ? [parsed.data] : [];
  });
};

/**
 * Reads what this release understands from a manifest that a newer release may have produced.
 *
 * - Unknown top-level fields are ignored. Additions there must retain conservative behavior through
 *   existing fields for older readers; Action policies carry the corresponding derived approval.
 *   Other restrictions belong inside their entry.
 * - An entry with a field or value from a newer release is left out rather than stripped: its unknown
 *   part may change how the entry runs or who may use it, so guessing could widen access.
 * - Entries that depend on an entry that is not there follow it: a Query scoped to a missing type is
 *   left out, and a type whose reader is missing keeps no reader.
 * - A file provider with a field from a newer release is left out. Whether its operations are still
 *   there and match the contract is `fileProviderIssues`' job, which Core and consumers run.
 *
 * - An unreadable policy or one inconsistent with derived approval, review, or effect flags leaves
 *   out its Action. Policies for unknown Actions are dropped.
 *
 * Resource pages live at the top level so older releases keep the Type and reader. Unreadable
 * pages and pages without a readable Type/reader are omitted; live prefix ownership is checked separately.
 * Every other entry stays available.
 */
const readableManifest = (value: unknown, personCatalog = false): unknown => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const sent = value as Record<string, unknown>;
  const types = readEntries(sent.types, CapabilityResourceTypeManifestSchema);
  const queries = readEntries(sent.queries, CapabilityQueryManifestSchema);
  const actions = readEntries(sent.actions, CapabilityActionManifestSchema);
  const commands = readEntries(sent.commands, CapabilityCommandManifestSchema);
  if (!types || !queries || !actions || !commands) return value;
  const events = sent.events === undefined ? undefined : readEntries(sent.events, CapabilityEventManifestSchema);
  const subscribes = sent.subscribes === undefined ? undefined : readEntries(sent.subscribes, CapabilitySubscriptionManifestSchema);
  if (events === null || subscribes === null) return value;
  const typeIds = new Set(types.map((type) => type.localId));
  const targetsReadable = (operation: CapabilityTargetDefinition) =>
    (!operation.target || typeIds.has(operation.target)) && Object.values(operation.refs ?? {}).every((type) => typeIds.has(type));
  const readableQueries = queries.filter(
    (query) => targetsReadable(query) && (query.universalSearch?.scopeTypes?.every((type) => typeIds.has(type)) ?? true),
  );
  const queryIds = new Set(readableQueries.map((query) => query.localId));
  const policies: Record<string, CapabilityActionPolicy> = {};
  const sentPolicies = sent.policies;
  // Not a plain policy map: leave the value to the manifest schema, which rejects it.
  if (
    sentPolicies !== undefined &&
    (sentPolicies === null ||
      typeof sentPolicies !== "object" ||
      (Object.getPrototypeOf(sentPolicies) !== Object.prototype && Object.getPrototypeOf(sentPolicies) !== null))
  )
    return value;
  const readableActions = actions.filter((action) => {
    if (!targetsReadable(action)) return false;
    if (!sentPolicies || typeof sentPolicies !== "object" || !Object.hasOwn(sentPolicies, action.localId)) return true;
    const parsed = CapabilityActionPolicySchema.safeParse(Object.getOwnPropertyDescriptor(sentPolicies, action.localId)?.value);
    if (!parsed.success) return false;
    const policy = parsed.data;
    const approval = "silent" in policy ? "rememberable" : undefined;
    if (action.approval !== approval || !action.review || ("silent" in policy && (action.destructive || action.openWorld))) return false;
    policies[action.localId] = policy;
    return true;
  });
  const {
    accountSource: sentAccountSource,
    calendarSource: sentCalendarSource,
    fileProvider: sentProvider,
    policies: _policies,
    resourcePages: sentPages,
    resourceTypes: sentModels,
    discussions: sentDiscussions,
    appStatus: sentAppStatus,
    code: sentCode,
    ...rest
  } = sent;
  const models = readEntries(sentModels ?? [], CapabilityResourceTypeModelSchema) ?? [];
  const resourceTypes = models.flatMap((model) => {
    const type = types.find((type) => type.localId === model.type);
    if (!type || (model.container && !typeIds.has(model.container))) return [];
    const seen = new Set([model.type]);
    let parent = model.container;
    while (parent) {
      if (seen.has(parent)) return [];
      seen.add(parent);
      parent = models.find((candidate) => candidate.type === parent)?.container;
    }
    if (models.filter((candidate) => candidate.type === model.type).length !== 1) return [];
    const { view, readable, ...rest } = model;
    return [
      {
        ...rest,
        ...(readable &&
        (readableQueries.some((query) => query.localId === `${model.type}.readable` && query.appOnly === true) ||
          // Core validates the full manifest before hiding app-only queries from person catalogs.
          (personCatalog &&
            Array.isArray(sent.queries) &&
            !sent.queries.some(
              (query: unknown) =>
                typeof query === "object" && query !== null && "localId" in query && query.localId === `${model.type}.readable`,
            )))
          ? { readable }
          : {}),
        ...(view && type.reader && queryIds.has(type.reader) ? { view } : {}),
      },
    ];
  });
  const role = CapabilityDiscussionsManifestSchema.safeParse(sentDiscussions);
  const discussions =
    role.success &&
    typeIds.has(role.data.item) &&
    queryIds.has(role.data.containers) &&
    (!role.data.activity || queryIds.has(role.data.activity))
      ? role.data
      : undefined;
  const statusRole = CapabilityAppStatusManifestSchema.safeParse(sentAppStatus);
  const appStatus =
    statusRole.success &&
    queryIds.has(statusRole.data.summary) &&
    queryIds.has(statusRole.data.detail) &&
    readableActions.some((action) => action.localId === statusRole.data.forget)
      ? statusRole.data
      : undefined;
  const codeRole = CapabilityCodeManifestSchema.safeParse(sentCode);
  const code =
    codeRole.success &&
    codeRole.data.owners.every((id) => types.some((type) => type.localId === id && type.reader && queryIds.has(type.reader))) &&
    (!codeRole.data.ownerRead || queryIds.has(codeRole.data.ownerRead)) &&
    (!codeRole.data.ownerLookup || queryIds.has(codeRole.data.ownerLookup))
      ? codeRole.data
      : undefined;
  const provider = CapabilityFileProviderManifestSchema.safeParse(sentProvider);
  const calendar = CapabilityCalendarSourceManifestSchema.safeParse(sentCalendarSource);
  const accountSource = CapabilityAccountSourceManifestSchema.safeParse(sentAccountSource);
  const pageCounts = new Map<string, number>();
  const resourcePages =
    Array.isArray(sentPages) && sentPages.length <= MAX_MANIFEST_ENTRIES * RESOURCE_PAGES_PER_TYPE
      ? sentPages.flatMap((value) => {
          const page = CapabilityResourcePageManifestSchema.safeParse(value);
          if (!page.success) return [];
          const type = types.find((type) => type.localId === page.data.type);
          const count = pageCounts.get(page.data.type) ?? 0;
          if (!type?.reader || !queryIds.has(type.reader) || count >= RESOURCE_PAGES_PER_TYPE) return [];
          pageCounts.set(page.data.type, count + 1);
          return [page.data];
        })
      : [];
  return {
    ...rest,
    ...(sentModels !== undefined ? { resourceTypes } : {}),
    ...(discussions ? { discussions } : {}),
    ...(code ? { code } : {}),
    ...(appStatus ? { appStatus } : {}),
    ...(sentPages !== undefined ? { resourcePages } : {}),
    ...(provider.success ? { fileProvider: provider.data } : {}),
    ...(calendar.success ? { calendarSource: calendar.data } : {}),
    ...(accountSource.success ? { accountSource: accountSource.data } : {}),
    types: types.map((type) => {
      if (!type.reader || queryIds.has(type.reader)) return type;
      const { reader: _missing, ...withoutReader } = type;
      return withoutReader;
    }),
    queries: readableQueries,
    actions: readableActions,
    ...(sentPolicies !== undefined ? { policies } : {}),
    commands,
    ...(events
      ? {
          events: events.filter(
            (event) =>
              typeIds.has(event.subject) &&
              (!event.place || types.some((type) => type.localId === event.place && type.reader && queryIds.has(type.reader))),
          ),
        }
      : {}),
    ...(subscribes ? { subscribes } : {}),
  };
};

/**
 * Reads a manifest from any Cloud release with the same protocol version (see `readableManifest`).
 * Producers stay strict: `app.start()` registers exactly the manifest its release defines.
 */
export const CapabilityManifestSchema = z.preprocess(
  (value) => readableManifest(value),
  z.object({
    protocolVersion: z.literal(CAPABILITY_PROTOCOL_VERSION),
    appId: CapabilityAppIdSchema,
    sdkExportName: CodeSdkExportNameSchema.optional(),
    manifestHash: z.string().regex(/^[a-f0-9]{64}$/),
    types: z.array(CapabilityResourceTypeManifestSchema).max(MAX_MANIFEST_ENTRIES),
    queries: z.array(CapabilityQueryManifestSchema).max(MAX_MANIFEST_ENTRIES),
    actions: z.array(CapabilityActionManifestSchema).max(MAX_MANIFEST_ENTRIES),
    commands: z.array(CapabilityCommandManifestSchema).max(MAX_MANIFEST_ENTRIES),
    // Optional without a default: a manifest without a provider keeps the shape and hash of earlier releases.
    fileProvider: CapabilityFileProviderManifestSchema.optional(),
    calendarSource: CapabilityCalendarSourceManifestSchema.optional(),
    accountSource: CapabilityAccountSourceManifestSchema.optional(),
    discussions: CapabilityDiscussionsManifestSchema.optional(),
    code: CapabilityCodeManifestSchema.optional(),
    appStatus: CapabilityAppStatusManifestSchema.optional(),
    resourceTypes: z.array(CapabilityResourceTypeModelSchema).max(MAX_MANIFEST_ENTRIES).optional(),
    policies: z.record(CapabilityLocalIdSchema, CapabilityActionPolicySchema).optional(),
    events: z.array(CapabilityEventManifestSchema).max(MAX_MANIFEST_ENTRIES).optional(),
    subscribes: z.array(CapabilitySubscriptionManifestSchema).max(MAX_MANIFEST_ENTRIES).optional(),
    resourcePages: z
      .array(CapabilityResourcePageManifestSchema)
      .max(MAX_MANIFEST_ENTRIES * RESOURCE_PAGES_PER_TYPE)
      .optional(),
  }),
);

export type CapabilityResourceTypeManifest = z.infer<typeof CapabilityResourceTypeManifestSchema>;
export type CapabilityQueryManifest = z.infer<typeof CapabilityQueryManifestSchema>;
export type CapabilityActionManifest = z.infer<typeof CapabilityActionManifestSchema>;
export type CapabilitySearchTagManifest = z.infer<typeof CapabilitySearchTagManifestSchema>;
export type CapabilityManifest = z.infer<typeof CapabilityManifestSchema>;

export const capabilityActionPolicy = (manifest: CapabilityManifest, localId: string): CapabilityActionPolicy | undefined =>
  manifest.policies && Object.hasOwn(manifest.policies, localId) ? manifest.policies[localId] : undefined;

export const cloudResourceRefAppId = (ref: CloudResourceRef): string => ref.type.slice(0, ref.type.indexOf("."));

/** Resolves a resource reference against one current, validated app manifest. */
export const resolveCapabilityResourceReader = (manifest: CapabilityManifest, ref: CloudResourceRef): CapabilityQueryManifest | null => {
  if (cloudResourceRefAppId(ref) !== manifest.appId) return null;
  const prefix = `${manifest.appId}.`;
  const type = manifest.types.find((candidate) => candidate.localId === ref.type.slice(prefix.length));
  if (!type?.reader) return null;
  return manifest.queries.find((candidate) => candidate.localId === type.reader) ?? null;
};

/** Like the manifest, catalog entries, pages, and their pagination ignore fields that a newer Cloud release added. */
export const CapabilityEventCatalogEntrySchema = z.object({
  type: CapabilityQualifiedIdSchema,
  version: z.number().int().positive(),
  title: z.string().min(1).max(120),
  description: z.string().min(1).max(1000),
  subject: CapabilityQualifiedIdSchema,
  place: CapabilityQualifiedIdSchema.nullable(),
  automation: z.boolean(),
  dataSchema: z.record(z.string(), z.unknown()),
  subscribers: z.array(
    z.object({
      appId: CapabilityAppIdSchema,
      subscriptionId: z.string(),
      state: z.enum(["active", "blocked", "cancelled"]),
      reason: z.string().nullable(),
      firstSeenAt: z.iso.datetime({ offset: true }).optional(),
    }),
  ),
});
export type CapabilityEventCatalogEntry = z.infer<typeof CapabilityEventCatalogEntrySchema>;

export const CapabilityCatalogAppSchema = z.object({
  appId: CapabilityAppIdSchema,
  appName: z.string().min(1).max(200),
  appIcon: z.string().min(1).max(120),
  appDescription: z.string().max(1000),
  // This is Core's person projection, whose app-only queries have already been hidden.
  manifest: z.preprocess((value) => readableManifest(value, true), CapabilityManifestSchema.out),
  events: z.array(CapabilityEventCatalogEntrySchema).max(MAX_MANIFEST_ENTRIES).optional(),
});

export const CapabilityCatalogSchema = z.object({
  protocolVersion: z.literal(CAPABILITY_PROTOCOL_VERSION),
  apps: z.array(CapabilityCatalogAppSchema).max(25),
  page: z.discriminatedUnion("hasMore", [CapabilityPageSchema.options[0].strip(), CapabilityPageSchema.options[1].strip()]),
});

export type CapabilityCatalog = z.infer<typeof CapabilityCatalogSchema>;
