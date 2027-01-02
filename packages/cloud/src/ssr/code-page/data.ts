import type { DateContext } from "@k2b/stdlib";
import { z } from "zod";
import type { CapabilityClientResult, CapabilityInvocation } from "../../capabilities/types";
import { type CodeOutputWindow, CodeOutputWindowSchema } from "../../code/output";
import type { SecretSchema } from "../../code/secret-metadata";
import type { CloudResourceRef } from "../../contracts/capabilities";
import { CODE_BRIDGE_REFUSAL_KINDS, type CodeBridgeRefusalKind } from "../../contracts/code-call";
import { CodeInternetOriginsSchema } from "../../contracts/code-internet";
import type { CodeOwnerAccount } from "../../contracts/code-owner-account";
import type { CodeOwnerPages } from "../../contracts/code-owner-pages";
import type { CodeActivityReadModel, CodeRunReadModel, CodeVersionReadModel } from "../../contracts/code-read-model";
import { type CodePageLinks, CodePageLinksSchema } from "../../contracts/code-routes";
import type { SecretPerson } from "../../shared/code-people";
import type { CodeSourceTabInitial } from "./source-tab-load";
import type { CodeOperationLabels } from "./targets";

/**
 * The shared Code page reads Core's public `core.code.*` queries and the Core activation routes, like any
 * application could. These schemas keep only the fields the page shows; Core's contracts stay the authority and
 * may add fields.
 */
const CodeSchema = z.object({
  id: z.string(),
  title: z.string(),
  database: z
    .object({
      bytes: z.number().nullable(),
      limit: z.number(),
      state: z.enum(["unused", "ready", "unavailable"]),
      owner: z.object({ reserved: z.number(), limit: z.number() }).optional(),
      canExport: z.boolean().optional(),
      unused: z
        .object({ since: z.string(), deleteAt: z.string().nullable(), namespace: z.string(), canDelete: z.boolean().optional() })
        .optional(),
    })
    .optional(),
  /** Today's AI reference cost against the Code's daily allowance; null spent when Core cannot measure it. */
  ai: z.object({ unit: z.string(), spent: z.number().nullable(), limit: z.number() }).optional(),
  /** A2: the credentialless account handle; A3b uses this in the refusal notice. */
  serviceAccountHandle: z.string().nullable().optional(),
  state: z.enum(["draft", "active", "paused", "deleting"]),
  activeVersionId: z.string().nullable(),
  activatedAt: z.string().nullable().optional(),
  activatedBy: z.object({ name: z.string() }).nullable().optional(),
  pausedBy: z.object({ name: z.string(), isYou: z.boolean().optional() }).nullable().optional(),
  pausedAt: z.string().nullable().optional(),
  needsReconfirmation: z.boolean().optional(),
  pauseReason: z.string().nullable(),
});
export const CodeReadSchema = z.object({
  code: CodeSchema.extend({
    owner: z.union([z.object({ kind: z.literal("person"), userId: z.string() }), z.object({ kind: z.enum(["resource", "app"]) })]),
  }),
  permission: z.enum(["editor", "reader"]),
});
export const CodeListSchema = z.object({
  items: z.array(CodeSchema.extend({ permission: z.enum(["editor", "reader"]) })),
  nextCursor: z.string().nullable(),
});
const VersionSchema = z.object({
  id: z.string(),
  number: z.number().int(),
  createdBy: z.string().nullable(),
  createdAt: z.string(),
  /** The version's file paths; the page only counts them. */
  files: z.array(z.string()).optional(),
});
const VersionReceiptSchema = z.object({
  version: VersionSchema,
  status: z.enum([
    "submitted",
    "pending",
    "approved",
    "changes_requested",
    "rejected",
    "revoked",
    "withdrawn",
    "superseded",
    "expired",
    "cancelled",
  ]),
  decision: z
    .object({
      approved: z.boolean(),
      decidedBy: z.string().nullable(),
      decidedAt: z.string(),
      label: z.string(),
      /** The administrator's message with "changes requested" or "rejected"; older Cores leave it out. */
      comment: z.string().nullable().optional(),
    })
    .nullable(),
  /** When the version last ran (`until` null while it runs); null when it never ran. Older Cores leave it out. */
  active: z.object({ from: z.string(), until: z.string().nullable() }).nullable().optional(),
  /** The author's one line on what the version changes; null without one. Older Cores leave it out. */
  summary: z.string().nullable().optional(),
});
export const VersionListSchema = z.object({ items: z.array(VersionReceiptSchema), nextBefore: z.number().int().nullable() });
export const VersionReadSchema = z.object({
  pages: CodePageLinksSchema.nullable().optional(),
  version: VersionSchema,
  content: z.object({ text: z.string(), nextOffset: z.number().int().nullable() }).nullable(),
});
const PermissionSchema = z.object({
  operation: z.string(),
  target: z.object({ type: z.string(), id: z.string().nullable() }).nullable(),
  file: z.string(),
  line: z.number().int(),
});
/** The parts of the checked version manifest the page shows. */
export const ManifestSchema = z.object({
  /** Reviewed secret bindings: which secret and destination this version may use, for the secrets tab. */
  secrets: z.array(z.object({ name: z.string(), binding_revision: z.string(), origin: z.string() })).optional(),
  internet: CodeInternetOriginsSchema.optional(),
  database: z.boolean().optional(),
  entrypoints: z.array(
    z.object({
      kind: z.enum(["schedule", "manual", "event", "route"]),
      route: z
        .object({
          method: z.string(),
          path: z.string(),
          public: z.boolean(),
          page: z.boolean().optional(),
          download: z.literal(true).optional(),
          audience: z.literal("owner-data").optional(),
        })
        .optional(),
      event: z.object({ type: z.string(), version: z.number(), place: z.object({ type: z.string(), id: z.string() }) }).optional(),
      entrypoint: z.string(),
      title: z.string().optional(),
      cron: z.string().nullable(),
      at: z.string().optional(),
      timeZone: z.string().optional(),
    }),
  ),
  permissions: z.array(PermissionSchema),
});
export const VersionDiffSchema = z.object({
  staleComparison: z.boolean(),
  binding: z.object({ comparisonVersionId: z.string().nullable() }),
  files: z.array(z.object({ path: z.string(), lines: z.array(z.object({ kind: z.enum(["same", "add", "del"]), text: z.string() })) })),
  permissions: z.array(PermissionSchema),
});
const RunSchema = z.object({
  id: z.string(),
  versionId: z.string(),
  trigger: z.enum(["manual", "schedule", "event", "path"]),
  entrypoint: z.string(),
  title: z.string().optional(),
  state: z.enum(["queued", "running", "succeeded", "failed", "cancelled", "skipped"]),
  outcome: z.string().nullable(),
  /** The first call a target refused. It names no target, so readers get it too; older Cores leave it out. */
  firstRefusedCallOrdinal: z.number().int().positive().nullable().optional(),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  endedAt: z.string().nullable(),
  /** The failed run this one starts again. */
  rerunOf: z.string().nullable().optional(),
  /** Who started it again, as the directory shows them to this viewer. */
  rerunByName: z.string().nullable().optional(),
});
export const EventDeliverySchema = z.object({
  id: z.string(),
  eventId: z.string(),
  eventType: z.string(),
  state: z.enum(["pending", "retrying", "failed"]),
  code: z.string().nullable(),
  attempts: z.number(),
  createdAt: z.string(),
});
/** Core's `code.run.days`: one entry per local day, oldest first. */
export const RunDaysSchema = z.object({
  days: z.array(z.object({ day: z.string(), succeeded: z.number().int(), failed: z.number().int() })),
});
export type CodePageRunDay = z.infer<typeof RunDaysSchema>["days"][number];
/** Core's `code.run.failures`: failed and cancelled runs in the window and the newest of them. */
export const RunFailuresSchema = z.object({
  failed: z.number().int(),
  latestFailure: z.object({ runId: z.string(), at: z.string() }).nullable(),
});
/** Core's calls and failures per route over seven days: a bounded prefix of the routes, `truncated` when more exist. */
export const RouteCountsSchema = z.object({
  items: z.array(z.object({ entrypoint: z.string(), calls: z.number().int(), failed: z.number().int() })),
  truncated: z.boolean(),
});
export type CodePageRouteCounts = z.infer<typeof RouteCountsSchema>;
export const RunListSchema = z.object({
  items: z.array(RunSchema),
  nextCursor: z.string().nullable(),
  eventDeliveries: z.array(EventDeliverySchema).optional(),
});
const CallSchema = z.object({
  ordinal: z.number().int(),
  kind: z.enum(["query", "action"]),
  capability: z.string(),
  call: z.json().nullable(),
  result: z.json().nullable(),
  state: z.enum(["running", "succeeded", "failed", "uncertain"]),
  /** How the bridge classified a refusal while it still knew the target's status. */
  refusalKind: z.enum(CODE_BRIDGE_REFUSAL_KINDS).nullable().optional(),
  startedAt: z.string(),
});
export const RunReadSchema = z.object({
  run: RunSchema,
  contents: z
    .object({
      input: z.json(),
      consoleOutput: CodeOutputWindowSchema.nullable().optional(),
      inputChunked: z.boolean(),
      content: z.object({ text: z.string(), nextOffset: z.number().int().nullable() }).nullable(),
      calls: z.array(CallSchema),
      nextCursor: z.number().int().nullable(),
      /** The call `run.firstRefusedCallOrdinal` names, read in the same request. */
      firstRefusedCall: z
        .object({
          ordinal: z.number().int(),
          kind: z.enum(["query", "action"]),
          capability: z.string(),
          target: z.object({ type: z.string(), id: z.string() }).nullable(),
        })
        .nullable()
        .optional(),
    })
    .nullable(),
});
export const ActivationSchema = z.object({
  id: z.string(),
  versionId: z.string(),
  state: z.enum(["pending", "preflight", "applying", "waiting", "rolling_back", "failed", "active", "cancelled"]),
  failure: z
    .object({
      target: z.object({ type: z.string(), id: z.string() }).nullable(),
      code: z.string(),
      reason: z.string(),
    })
    .nullable(),
});
export type CodeActivationStatus = z.infer<typeof ActivationSchema>;
export const StartSchema = z.object({ runId: z.string(), duplicate: z.boolean() });
/**
 * The chat personal Code writes to with `chat.send` (Core's `code.chat_binding.read`). Only the owner reads the chat's
 * title and may change it; others learn only that one is bound. Resource Code has none.
 */
export const CodeChatBindingSchema = z.object({
  codeId: z.string(),
  revision: z.number().int(),
  canChange: z.boolean(),
  chat: z
    .discriminatedUnion("state", [
      z.object({
        state: z.literal("available"),
        id: z.string(),
        title: z.string(),
        href: z.string(),
      }),
      z.object({
        state: z.literal("unavailable"),
        reason: z.enum(["archived", "deleted"]),
        id: z.string().optional(),
        title: z.string().optional(),
      }),
      z.object({ state: z.literal("hidden") }),
    ])
    .nullable(),
});
export type CodeChatBinding = z.infer<typeof CodeChatBindingSchema>;
export const AutomationListSchema = z.object({
  items: z.array(
    z.object({
      entrypoint: z.string(),
      title: z.string().optional(),
      nextRunAt: z.string().nullable(),
      nextRunState: z.enum(["planned", "none", "unavailable"]).optional(),
      lastRun: z
        .object({
          id: z.string(),
          state: z.enum(["queued", "running", "succeeded", "failed"]),
          createdAt: z.string(),
          endedAt: z.string().nullable(),
          reason: z.string().nullable(),
        })
        .nullable(),
    }),
  ),
});
/** Core's newest run of one automation that did something, with why it failed when it did. */
export type CodePageLatestRun = NonNullable<z.infer<typeof AutomationListSchema>["items"][number]["lastRun"]>;
/** Metadata only: Core has no operation that returns a secret's value. */
export { SecretListSchema, SecretSetSchema } from "../../code/secret-metadata";

/** What the owner's navigation shows: an entry when the person may see this Code, and a warning dot when it needs someone. */
export type CodeAttention = { visible: boolean; attention: boolean };

/** One caller-supplied transport: the server passes the request's credentials, the browser its session. */
export type CodePageInvoke = <T extends z.ZodType>(
  invocation: CapabilityInvocation,
  schema: T,
) => Promise<CapabilityClientResult<z.output<T>>>;
export const coreQuery = (capabilityId: string, input: unknown): CapabilityInvocation => ({
  appId: "core",
  capabilityId,
  kind: "query",
  input,
});
/** Direct Core HTTP routes return `{ data }`; capability clients already validate their own envelope. */
export const wrapped = <T extends z.ZodType>(schema: T) => z.object({ data: schema });

export type CodePagePerson = SecretPerson;
/**
 * A target or the owner, described from its app's manifest in the registry. The page never asks the target's app, so
 * a foreign target has only its type, ID and, where the type's page pattern allows, a link; its app names it once
 * someone opens that link and may read it.
 */
export type CodePageTarget = {
  key: string;
  ref: { type: string; id: string };
  /** The owner's own title, or an app's name for an app-wide target; null for every other target. */
  title: string | null;
  /** The target type's name in its app, such as "Space". */
  typeTitle: string | null;
  /** The target type's icon class from its app's catalog. */
  icon: string | null;
  /** The owner resource itself. */
  own: boolean;
  /** The type's page with only this ID filled in; null when its pattern needs more than the ID or it has none. */
  href: string | null;
};
/** Operations at one target, as the checker read them from the handles in the Code: what it calls, not what it may. */
export type CodePageTargetRow = {
  target: CodePageTarget;
  /** Operations of the running version. */
  operations: string[];
  /** Operations only the waiting version adds here. */
  newOperations: string[];
};
/** One target the waiting version needs, for the switch-on dialog. The owner is always checked. */
export type CodePageActivationRow = { target: CodePageTarget; operations: string[]; isNew: boolean };
export type CodePageRun = z.infer<typeof RunSchema> & { versionNumber: number | null };
export type CodePageCall = {
  ordinal: number;
  kind: "query" | "action";
  capability: string;
  target: { type: string; id: string } | null;
  /** Additional resources the call named. */
  refs: { type: string; id: string }[];
  /** How the bridge classified its refusal; null for calls it did not refuse and for older records. */
  refusal: CodeBridgeRefusalKind | null;
  /** Stable budget refusal from Core, kept separately from the policy classification. */
  refusalCode?: "code_ai_budget_limit" | "code_ai_daily_budget_limit" | "code_ai_owner_daily_budget_limit";
  state: "running" | "succeeded" | "failed" | "uncertain";
  /** A short readable summary of the result or error, never the full payload. */
  summary: string | null;
  /** When the call began; the run's detail writes it as the distance from the run's start ("+0,11 s"). */
  startedAt: string;
};
export type CodePageRunDetail = {
  consoleOutput?: CodeOutputWindow | null;
  run: CodePageRun;
  /** Null for readers: they see when and how a run ended, never its contents. */
  calls: CodePageCall[] | null;
  nextCallCursor: number | null;
  /** The run's input, needed to run it again. */
  input: unknown;
  /** The refusal this failed run recorded; null when it did not fail or recorded none. */
  refusal: CodePageRefusal | null;
  /** The input is too large to carry along; "Run again" points to cld code instead. */
  inputTooLarge: boolean;
};
/** The event an automation follows: its title from its app's catalog, null when unknown, and its place as a target. */
export type CodePageEvent = { type: string; title: string | null; place: CodePageTarget };
export type CodePageAutomation = {
  entrypoint: string;
  /** Reviewed human title; absent on older versions. */
  title?: string;
  kind: "schedule" | "manual" | "event" | "route";
  pageLink?: CodePageLinks["pages"][number];
  route?: z.infer<typeof ManifestSchema>["entrypoints"][number]["route"];
  event?: CodePageEvent;
  cron: string | null;
  at?: string;
  timeZone?: string;
  /** Only the waiting version has it. */
  isNew: boolean;
  lastRun: CodePageRun | null;
  /**
   * Core's newest run of this automation, also when it is older than the runs the page loaded; "unavailable" when Core
   * could not say. A new automation of the waiting version has none.
   */
  latestRun?: CodePageLatestRun | null | "unavailable";
  /** When the scheduler runs it next; absent when it does not or Core cannot say. */
  nextRunAt?: string | null;
  /** When it runs, in words from the version's read model, such as "every 15 minutes" or an event as a sentence. */
  timingText?: string;
  nextRunState?: "planned" | "none" | "unavailable";
};
/**
 * A refused call of a failed run, as the bridge recorded it. It is a fact, not the run's cause: the Code may have
 * caught the refusal and failed for another reason.
 */
export type CodePageRefusal = {
  /**
   * `target_refused`: the target answered 403 or 404, so either the account lacks the right or the target does not
   * exist. `chat_of_shared_agent`: Code writes only into chats of its person's own agents. `policy`: the Cloud admin's
   * policy never allows the call. `approval`: this version needs the Cloud admin's approval for it.
   */
  kind: Extract<CodeBridgeRefusalKind, "target_refused" | "chat_of_shared_agent" | "policy" | "approval">;
  code?: "code_ai_budget_limit" | "code_ai_daily_budget_limit" | "code_ai_owner_daily_budget_limit";
  runId: string;
  versionId: string;
  /** What the Code called; null for readers, who see no calls, because a target ID can come from runtime data. */
  call: { capability: string; title: string | null; target: CodePageTarget | null } | null;
};
export type CodePageVersion = {
  id: string;
  number: number;
  /** Null for a version older than the loaded history page; its receipt was not read. */
  status: z.infer<typeof VersionReceiptSchema>["status"] | null;
  createdBy: CodePagePerson | null;
  createdAt: string;
  decisionLabel: string | null;
  decidedBy: CodePagePerson | null;
  /** The administrator's message with "changes requested" or "rejected". */
  decisionComment?: string | null;
  decidedAt?: string | null;
  active: boolean;
  /** When it last ran, from its latest switch-on until the next one (`until` null while it runs); null: never ran or unknown. */
  ran?: { from: string; until: string | null } | null;
  /** The author's one line on what it changes; null: none recorded or unknown. */
  summary?: string | null;
};

/** The first page resolves names on the server. Later pages have only the receipt. */
export const versionView = (
  receipt: Pick<z.infer<typeof VersionListSchema>["items"][number], "version"> &
    Partial<Pick<z.infer<typeof VersionListSchema>["items"][number], "status" | "decision" | "active" | "summary">>,
  activeVersionId: string | null,
  people?: ReadonlyMap<string, CodePagePerson>,
): CodePageVersion => ({
  id: receipt.version.id,
  number: receipt.version.number,
  status: receipt.status ?? null,
  createdBy: receipt.version.createdBy ? (people?.get(receipt.version.createdBy) ?? null) : null,
  createdAt: receipt.version.createdAt,
  decisionLabel: receipt.decision?.label ?? null,
  decidedBy: receipt.decision?.decidedBy ? (people?.get(receipt.decision.decidedBy) ?? null) : null,
  decisionComment: receipt.decision?.comment ?? null,
  decidedAt: receipt.decision?.decidedAt ?? null,
  active: receipt.version.id === activeVersionId,
  ran: receipt.active ?? null,
  summary: receipt.summary ?? null,
});

export type CodePageDiff = {
  version: CodePageVersion;
  /** The previous version's number; null for a first version, "unknown" when it could not be read. */
  comparison: number | "unknown" | null;
  staleComparison: boolean;
  internet: string[] | null;
  files: z.infer<typeof VersionDiffSchema>["files"];
  permissions: { operation: string; target: CodePageTarget | null; file: string; line: number }[];
};
/** One secret of this Code: where its value may go and who wrote it, never the value. */
export type CodePageSecret = z.infer<typeof SecretSchema> & {
  valueSetBy: CodePagePerson | null;
  valueSetAt: string | null;
  /** The running and the waiting version, when they use this name. */
  usedIn: { number: number; state: "active" | "waiting" }[];
  /** No saved version uses this destination yet, so submitting one is still open. Null when that could not be read. */
  unsubmitted: boolean | null;
};
/** What just happened on the secrets tab, from the URL, so a reload keeps it. */
export type CodeSecretNotice = "replaced" | "submitted" | "saved" | "submit-failed" | "refused" | "unknown";
export type CodePageSecrets = {
  items: CodePageSecret[];
  /** More secrets than one page loads; `cld code secret list` reads them all. */
  more: boolean;
  selected: string | null;
  notice: CodeSecretNotice | null;
  /** The newest saved version, which a new destination is submitted against. */
  latest: { id: string; number: number } | null;
};
/**
 * The tab in the address (`?tab=`). `routes` and `rights` belong to the v2 project view (`CodeProject`). `versions` and
 * `secrets` stay addresses for existing links: the v2 view opens them on Files and Rights; the v1 page keeps their tabs.
 */
export type CodePageTab = "overview" | "runs" | "routes" | "code" | "rights" | "versions" | "secrets";
/** Which runs the runs tab lists, from `?filter=`. */
export type CodeRunFilter = "all" | "failed" | "skipped";
/**
 * The Code in words, from Core's read models: no source, no identifiers. Each part is null when Core could not answer;
 * the page then shows that part as not loaded, never as empty.
 */
export type CodePageWords = {
  /** The running version, else the newest one: description, what it may do, when it runs. */
  current: CodeVersionReadModel | null;
  /** The version waiting for a decision or for switching on: what changes, its examples. */
  proposal: CodeVersionReadModel | null;
  /** The version open on the versions tab. */
  selected: CodeVersionReadModel | null;
  /** Counted effects this week and the latest results; null for personal Code and when unavailable. */
  activity: CodeActivityReadModel | null;
  /** Runs in words by run ID: the listed runs on the runs tab, the last run on the overview. */
  runs: Record<string, CodeRunReadModel>;
};
export type CodePageReady = {
  kind: "ready";
  /** Core's live position read before this snapshot, so the browser replays runs that finished in between; null: unknown. */
  liveCursor?: string | null;
  /**
   * Reader Queries by resource type for the apps this Code acts in, so the browser names a new recent result the same
   * way the server named the first ones; a type without an entry stays unnamed.
   */
  recentReaders?: Record<string, string>;
  /** Personal Code's chat for `chat.send`; null when it could not be read, absent for resource Code. */
  chatBinding?: CodeChatBinding | null;
  code: z.infer<typeof CodeSchema>;
  /** The folder `cld code pull` writes this Code into, such as `me/c_8f2k1m` (codeFolder); absent when unknown. */
  folder?: string;
  permission: "editor" | "reader";
  versions: CodePageVersion[];
  /** Core could not list the versions; switching on waits until it can. */
  versionsFailed: boolean;
  moreVersions: boolean;
  active: CodePageVersion | null;
  /** The newest version awaiting approval or activation, when newer than the running one. */
  waiting: CodePageVersion | null;
  automations: CodePageAutomation[] | null;
  /** Core’s version-bound page projection; never inferred again in the browser. */
  pages?: CodePageLinks | null;
  /** Core's attention reasons for this Code, the same answer the owner's navigation uses; null when unavailable. */
  attentionReasons: string[] | null;
  /** Full declared lists for the running and waiting versions; null means the manifest could not be read. */
  internet: { active: string[] | null; waiting: string[] | null };
  databaseUsed?: boolean;
  /** What the running and the waiting version call; null when a manifest could not be read. */
  targets: CodePageTargetRow[] | null;
  /** The refusal of the newest finished run, when that run failed with one. */
  refusal: CodePageRefusal | null;
  /** What switching on the waiting version asks for; null without a waiting version or when unreadable. */
  waitingTargets: CodePageActivationRow[] | null;
  /** Titles and app names of the operations the targets and the version difference list. */
  operationLabels: CodeOperationLabels;
  runs: { items: CodePageRun[]; nextCursor: string | null; eventDeliveries?: z.infer<typeof EventDeliverySchema>[] } | null;
  run: CodePageRunDetail | null;
  /** The selected version and its difference to the previous one. */
  diff: CodePageDiff | null;
  /** The selected version or run could not be read. */
  selectionFailed: boolean;
  /** Only on the secrets tab, which only editors reach; null there when Core could not list them. */
  secrets: CodePageSecrets | null;
  /**
   * The newest version that waits for someone: for switching on, for an administrator, or for changes after a review.
   * Null when the running version is the newest.
   */
  proposal?: CodePageVersion | null;
  words?: CodePageWords;
  /** Secrets the running and the waiting version use, by name; the tab counts them. */
  secretNames?: string[];
  /** Which secret each internet address of the running version receives. */
  secretOrigins?: Record<string, string[]>;
  runFilter?: CodeRunFilter;
  /** v2's runs tab lists only this automation's runs (`?automation=` with its entrypoint). */
  runAutomation?: string;
  /** The page was opened on one run or one version; a phone then shows it instead of the list. */
  runSelected?: boolean;
  versionSelected?: boolean;
  /** Only on the code tab, which only editors reach. */
  sourceTab?: CodeSourceTabInitial | null;
  /** Only on the runs tab: runs per local day for its chart, oldest first; null when Core could not count them. */
  runDays?: CodePageRunDay[] | null;
  /**
   * Only on the routes tab: calls and failures per route entrypoint over seven days; null when Core could not count
   * them. A route missing from a truncated result has no count, never zero.
   */
  routeCounts?: CodePageRouteCounts | null;
  /**
   * Only on the overview and the routes tab: the route URLs this viewer may be given, one per route of the running
   * version (pages also open through their `pageLink`), and the routes' base. Null when the page-link selection
   * (`canDescribeCodePages`) gives this viewer no route URLs.
   */
  routeLinks?: { base: string; items: { entrypoint: string; href: string }[] } | null;
  /** How many files the running version has; null without one or when its metadata could not be read. */
  fileCount?: number | null;
  /**
   * Failed and cancelled runs of the last seven days and the newest of them, as Core's `code.run.failures` counts them;
   * null when Core could not answer.
   */
  failures?: { count: number; latest: { id: string; createdAt: string } | null } | null;
  /**
   * Only on the rights tab of a resource's Code, for a person who manages its owner, when the newest finished run was
   * refused at a target: the Code's account, ready as a proposed entry for that target's access dialog. Null when Core
   * returned none or could not answer; then the tab offers the handle instead.
   */
  account?: CodeOwnerAccount | null;
};
/**
 * A Code the person may not see. For a resource's Code, `pages` holds the pages Core lets this person open
 * (`core.code.owner.pages`, the same links as the owner's navigation), or null when Core did not answer. Nothing else
 * of the Code is read for them.
 */
export type CodePageHidden = { kind: "no-access"; pages?: CodeOwnerPages | null };
/** `loading`: a host that fetches the page in the browser shows its placeholder in the shape of the page. */
export type CodePageState = { kind: "none" } | CodePageHidden | { kind: "error" } | { kind: "loading" } | CodePageReady;
/** Serializable initial data from `loadCodePage`, rendered unchanged by the server and the browser. */
export type CodePageData = {
  /**
   * Whose Code this is. A resource's Code acts on behalf of `ref`; personal Code (`ref: null`) runs as its person, and
   * `title` is then the Code's own title.
   */
  owner: {
    kind: "resource" | "person";
    ref: CloudResourceRef | null;
    title: string;
    typeTitle: string | null;
    /** Personal Code of someone else, shared with the viewer: whose rights it runs with. Null for the viewer's own. */
    runsAs?: { name: string | null } | null;
  };
  /** This page's path; tabs and selections add query parameters, and "Copy link" shares it. */
  href: string;
  tab: CodePageTab;
  /**
   * The `?tab=` value when it names no platform tab, such as an app's own tab of the v2 project view
   * (`CodeProject` `tabs`); the platform tab is then the overview. Null without one.
   */
  hostTab?: string | null;
  canManageOwner: boolean;
  /** Activation needs an interactive browser session or a personal OAuth credential. */
  activation: { allowed: true } | { allowed: false; reason: "phone" | "credential" };
  /** A panel that works on Code with the person, offered as "Edit with …" under its own name and icon. */
  editor: { provider: string; label: string; icon: string } | null;
  dates: DateContext & { now: string };
  /** The page reloaded right after this version was switched on. */
  activatedNotice: number | null;
  /** The viewer is a Cloud admin, who decides approvals; others are not offered the approval link. */
  cloudAdmin: boolean;
  state: CodePageState;
};

export type { CloudResourceRef };
