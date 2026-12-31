import { CodeSdkExportNameSchema } from "./code-sdk-names";
import { CapabilityQualifiedIdSchema, type CloudResourceRef } from "./resource-reference";

export {
  CAPABILITY_QUALIFIED_ID_MAX_LENGTH,
  CapabilityQualifiedIdSchema,
  CLOUD_RESOURCE_ID_MAX_LENGTH,
  type CloudResourceRef,
  type CloudResourceReference,
  CloudResourceReferenceSchema,
  CloudResourceRefSchema,
} from "./resource-reference";

import { type CapabilityStreamDefinition, CapabilityStreamPolicySchema } from "./capability-streams";
import type { CapabilityCodeDefinition } from "./code-owner";
import { CapabilityCodeManifestSchema } from "./code-owner";
import { RESOURCE_PAGE_MAX_LENGTH, RESOURCE_PAGES_PER_TYPE, resourcePageIssue } from "./resource-pages";

export * from "./capability-streams";

import { z } from "zod";
import { CapabilityWidgetManifestSchema } from "#capability-widget-manifest";
import type { RequestAuthority } from "../server/middleware/auth";
import type { AppEventDefinition, AppEventSubscriptionDefinition } from "./app-events";
import {
  CAPABILITY_APP_ID_MAX_LENGTH,
  CAPABILITY_PROTOCOL_VERSION,
  type CapabilityActionPolicy,
  CapabilityActionPolicySchema,
  type CapabilityActionReviewResult,
  CapabilityAppIdSchema,
  type CapabilityInvocationBody,
  type CapabilityInvocationResult,
  CapabilityLocalIdSchema,
  type CapabilityOrigin,
  CapabilityPageSchema,
  CapabilitySearchTagManifestSchema,
  type CapabilityTargetDefinition,
  type CapabilityVia,
  type ResourceManagersInputSchema,
  type ResourcePrincipal,
  type ResourceReadableInput,
} from "./capability-calls";
import { CommandPathSchema } from "./commands";
import { OBJECT_SERVICE_ACCOUNT_LEVELS, type ObjectServiceAccountsDeclaration } from "./object-service-accounts";
import { type PlatformPermission, PlatformPermissionSchema } from "./platform-permission";
import type { AccessSubject, RequestActor, User } from "./shared";
import type { DashboardWidgetSize } from "./widget-limits";

export * from "./capability-calls";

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
   * `requestCaller(authority)` from `@k2b/cloud/server` names the acting account, the person and the sign-in.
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
  /**
   * People who manage an object of this type can give it service accounts with an API key. Cloud adds the routes; the
   * declaration only says who manages an object and where its grants stand.
   */
  serviceAccounts?: ObjectServiceAccountsDeclaration;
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
   * this operation, and a person resumes it to approve the new meaning. An agent that a person allowed to do it alone
   * follows the suggestion of the app again. A revision never goes down.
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
  /**
   * Only people do this. An agent never does it, and nobody can set that differently; no background mandate runs it either.
   * Use it for an Action that nobody may leave to an agent: a person may allow an agent to send or delete without a question.
   */
  unattended?: false;
  /**
   * Meaning revision of this local ID, starting at 2. Raise it only when the ID is reused with a new meaning, never
   * for compatible changes. Before the app serves a raised revision, Cloud pauses every active mandate that names
   * this operation, and a person resumes it to approve the new meaning. An agent that a person allowed to do it alone
   * follows the suggestion of the app again. A revision never goes down.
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
/** Makes the app a message-draft provider: local IDs of its senders Query and its create Action; see `messageDraftsIssues`. */
export type CapabilityMessageDraftsDeclaration = { senders: string; create: string };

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
  messageDrafts?: CapabilityMessageDraftsDeclaration;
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
export const CapabilityMessageDraftsManifestSchema = z
  .object({
    senders: CapabilityLocalIdSchema,
    create: CapabilityLocalIdSchema,
  })
  .strict();
export const CapabilityResourceTypeModelSchema = z
  .object({
    type: CapabilityLocalIdSchema,
    container: CapabilityLocalIdSchema.optional(),
    view: z.literal(true).optional(),
    /** Availability claim, retained in person catalogs even though the generated query is hidden. */
    readable: z.literal(true).optional(),
    /** People can give objects of this type service accounts, with one of these levels. */
    serviceAccountLevels: z.array(z.enum(OBJECT_SERVICE_ACCOUNT_LEVELS)).min(1).optional(),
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
    // No app suggests an irreversible or external effect without a question, whatever a remote manifest claims.
    if (action.approval && (action.destructive || action.openWorld)) return false;
    if (!sentPolicies || typeof sentPolicies !== "object" || !Object.hasOwn(sentPolicies, action.localId)) return true;
    const parsed = CapabilityActionPolicySchema.safeParse(Object.getOwnPropertyDescriptor(sentPolicies, action.localId)?.value);
    if (!parsed.success) return false;
    const policy = parsed.data;
    const approval = "silent" in policy ? "rememberable" : undefined;
    if (action.approval !== approval || !action.review || ("silent" in policy && (action.destructive || action.openWorld))) return false;
    if ("silent" in policy && policy.chat === "automatic" && action.idempotency !== "required") return false;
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
    eventGroups: sentEventGroups,
    discussions: sentDiscussions,
    messageDrafts: sentMessageDrafts,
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
  const draftsRole = CapabilityMessageDraftsManifestSchema.safeParse(sentMessageDrafts);
  const messageDrafts =
    draftsRole.success &&
    queryIds.has(draftsRole.data.senders) &&
    readableActions.some((action) => action.localId === draftsRole.data.create)
      ? draftsRole.data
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
  // A group is voluntary: one this release cannot use leaves its event as it is.
  const eventIds = new Set((events ?? []).map((event) => event.localId));
  const eventGroups =
    sentEventGroups && typeof sentEventGroups === "object" && !Array.isArray(sentEventGroups)
      ? Object.fromEntries(
          Object.entries(sentEventGroups).filter(([event, type]) => eventIds.has(event) && typeof type === "string" && typeIds.has(type)),
        )
      : {};
  return {
    ...rest,
    ...(sentModels !== undefined ? { resourceTypes } : {}),
    ...(sentEventGroups !== undefined ? { eventGroups } : {}),
    ...(discussions ? { discussions } : {}),
    ...(messageDrafts ? { messageDrafts } : {}),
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
    messageDrafts: CapabilityMessageDraftsManifestSchema.optional(),
    code: CapabilityCodeManifestSchema.optional(),
    appStatus: CapabilityAppStatusManifestSchema.optional(),
    resourceTypes: z.array(CapabilityResourceTypeModelSchema).max(MAX_MANIFEST_ENTRIES).optional(),
    policies: z.record(CapabilityLocalIdSchema, CapabilityActionPolicySchema).optional(),
    events: z.array(CapabilityEventManifestSchema).max(MAX_MANIFEST_ENTRIES).optional(),
    // Event to the local Type of its group. Beside the events, because an earlier release drops an event entry with an
    // unknown field, and with it the declaration, while it ignores an unknown field up here.
    eventGroups: z.record(CapabilityLocalIdSchema, CapabilityLocalIdSchema).optional(),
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

/** Local Type of the group an event declares. */
export const capabilityEventGroup = (manifest: Pick<CapabilityManifest, "eventGroups">, localId: string): string | undefined =>
  manifest.eventGroups && Object.hasOwn(manifest.eventGroups, localId) ? manifest.eventGroups[localId] : undefined;

/** Like the manifest, catalog entries, pages, and their pagination ignore fields that a newer Cloud release added. */
export const CapabilityEventCatalogEntrySchema = z.object({
  type: CapabilityQualifiedIdSchema,
  version: z.number().int().positive(),
  title: z.string().min(1).max(120),
  description: z.string().min(1).max(1000),
  subject: CapabilityQualifiedIdSchema,
  place: CapabilityQualifiedIdSchema.nullable(),
  // An earlier Core does not send it.
  group: CapabilityQualifiedIdSchema.nullable().default(null),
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
