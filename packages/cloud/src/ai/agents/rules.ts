import { type CapabilityManifest, capabilityActionPolicy } from "../../contracts/capabilities";
import {
  type CapabilityActionPolicy,
  CapabilityActionPolicySchema,
  type CapabilityActionReviewData,
  CapabilityActionReviewDataSchema,
  type CapabilityAskReason,
} from "../../contracts/capability-calls";
import type { AgentRule } from "./contracts";

/** What an app declares about one action or query, as far as it decides whether an agent may do it alone. */
export type AgentOperation =
  | { kind: "query"; revision: number }
  | {
      kind: "action";
      /** The meaning of the action. A setting of `auto` counts only for the revision that it stores. */
      revision: number;
      /** `unattended: false`: only people do this. */
      onlyPeople: boolean;
      policy: CapabilityActionPolicy | null;
      /** The action has a `review()`, so every call has an answer that must be handed over. */
      reviewed: boolean;
    };

/** Reads the declaration from the manifest of the app. `null`: the app has no action or query of this name. */
export const agentOperation = (manifest: CapabilityManifest, localId: string): AgentOperation | null => {
  const action = manifest.actions.find((candidate) => candidate.localId === localId);
  if (action)
    return {
      kind: "action",
      revision: action.revision ?? 1,
      onlyPeople: action.unattended === false,
      policy: capabilityActionPolicy(manifest, localId) ?? null,
      reviewed: action.review === true,
    };
  const query = manifest.queries.find((candidate) => candidate.localId === localId);
  return query ? { kind: "query", revision: query.revision ?? 1 } : null;
};

/**
 * Whether an agent does something alone (`auto`), asks first (`ask`) or never does it, and why.
 *
 * - `only_people`: the app says that only people do this. No setting changes it.
 * - `setting`: somebody has set it for this agent.
 * - `query`, `silent`: the app suggests `auto`, because it is a query or an action with a silent policy.
 * - A `CapabilityAskReason`: the policy or the review of this call asks for this reason. `changes_access` stands above a
 *   setting of `auto`.
 * - `no_policy`: the app says nothing about the action.
 * - `not_reviewed`: the app has not checked this call. It would be `auto` if its review had no objection.
 * - `unknown`: a level, a policy or a review that this version of Cloud cannot read.
 */
export type AgentDecision =
  | { level: "never"; reason: "only_people" | "setting" }
  | { level: "auto"; reason: "setting" | "query" | "silent" }
  | {
      level: "ask";
      reason: CapabilityAskReason | "setting" | "no_policy" | "not_reviewed" | "unknown";
      /**
       * Somebody has set `auto`, but the app has changed the meaning since then, and only therefore the agent asks for the
       * reason of the app. It is not there with `changes_access`, `not_reviewed` or `unknown`, which ask whatever the
       * setting says, and not when the agent does it alone because the app suggests it. So whoever shows if a setting still
       * counts compares its revision with the one of the operation.
       */
      outdated?: true;
    };

/**
 * The one answer to the question whether an agent may do something alone. It is pure, so that a page shows the same
 * answer that a turn follows. The rules, in this order:
 *
 * 1. What only people do, an agent never does.
 * 2. A setting that still counts applies. `auto` counts only for the meaning that it was set for, `ask` and `never` always.
 * 3. Otherwise the app suggests: a query and an action with a silent policy run alone, unless the review asks for this
 *    call. Every other action asks.
 * 4. What changes access is never `auto`, whoever says so. Neither is a call without the review that its action has, nor
 *    anything that this version of Cloud cannot read.
 *
 * `review` is the whole answer of the app for this call. `null` means that there is none: nobody asked, the app failed, or
 * the action has no `review()`. A review without an objection is an answer, not `null`.
 */
export const decideForAgent = ({
  operation,
  setting,
  review,
}: {
  operation: AgentOperation;
  setting: Pick<AgentRule, "level" | "revision"> | null;
  review: CapabilityActionReviewData | null;
}): AgentDecision => {
  const action = operation.kind === "action" ? operation : null;
  if (action?.onlyPeople) return { level: "never", reason: "only_people" };
  if (setting?.level === "never") return { level: "never", reason: "setting" };

  // Both are read again here, because nothing after this function holds back a form that nobody knows. The old form of a
  // review has only a message. It is an answer, but it cannot name a reason.
  const answer = review === null ? null : CapabilityActionReviewDataSchema.safeParse(review);
  const reviewAsks = answer?.success && "sentence" in answer.data ? answer.data.ask : undefined;
  const policy = action && action.policy !== null ? CapabilityActionPolicySchema.safeParse(action.policy) : null;
  const policyAsks = policy?.success && "ask" in policy.data ? policy.data.ask : undefined;
  if (reviewAsks === "changes_access" || policyAsks === "changes_access") return { level: "ask", reason: "changes_access" };
  if (setting?.level === "ask") return { level: "ask", reason: "setting" };

  const known =
    (action !== null || operation.kind === "query") &&
    (setting === null || setting.level === "auto") &&
    policy?.success !== false &&
    answer?.success !== false;
  if (!known) return { level: "ask", reason: "unknown" };

  const allowed = setting !== null && setting.revision === operation.revision;
  const appAsks = action ? (reviewAsks ?? policyAsks ?? (policy ? undefined : "no_policy")) : undefined;
  if (appAsks && !allowed) return { level: "ask", reason: appAsks, ...(setting ? { outdated: true } : {}) };

  if (action?.reviewed && !answer) return { level: "ask", reason: "not_reviewed" };
  return { level: "auto", reason: allowed ? "setting" : action ? "silent" : "query" };
};
