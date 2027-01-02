import type { SQL } from "bun";
import { z } from "zod";
import { userFromActor } from "../../_internal/acting-user";
import { approvalMessages } from "../../approvals/messages";
import { capabilityRequestHash } from "../../capabilities/claims";
import { presentReview } from "../../capabilities/legacy-review-view";
import { restoreReviewSnapshot, reviewNeedsRenewal, serializeReviewSnapshot } from "../../capabilities/review-storage";
import { APPROVAL_ACP_CLIENT } from "../../contracts/approvals";
import type { CapabilityActionReviewData } from "../../contracts/capabilities";
import {
  CAPABILITY_MAX_REVIEW_BYTES,
  CapabilityActionReviewPresentationSchema,
  CloudResourceHrefSchema,
} from "../../contracts/capabilities";
import { sql } from "../../runtime/clients";
import { isAppSessionActor } from "../../server/actor";
import type { RequestActor, RequestAuthority, RequestCredentialKind } from "../../server/middleware/auth";
import { get as getUser } from "../accounts/users";
import { audit } from "../audit";
import { toPgTextArray } from "../postgres";
import { ConfirmedBrowserSignInError, requireConfirmedBrowserSignIn } from "../session/recent";
import { approvalAdminActor, hasApprovalRoleAccess } from "./authority";
import { compactApprovalDetailsSql } from "./content";
import { approvalDecisionHints } from "./hints";
import { hasOtherApprovalAdmin, listApprovalAdminRecipients, lockCodeAdminPopulation } from "./policy";

export type { ApprovalRoleContext } from "./authority";
export { readApprovalContent } from "./content";
export { approvalDecisionHints } from "./hints";
export { countPending, listPending, presentPendingApproval } from "./list";
export { migrateApprovals } from "./migrate";
export { listApprovalAdminRecipients } from "./policy";
export { type ApprovalActionPolicy, loadApprovalActionPolicies, pendingApprovalCard } from "./question";

// Derived from chat's AI_ACTION_BUDGET_MS and Studio's one-day abandonment of pending calls.
export const APPROVAL_MAX_WAIT_MS = 24 * 60 * 60_000;
export type ApprovalDecisionChannel = "web_session" | "app_session" | "oauth" | "api_key" | "invocation" | "acp_bridge" | "cloud_login";
/** Action consent belongs to one person; a Code version is reviewed by the Cloud-admin role. */
export type ApprovalKind = "action" | "code_version";
/** The only platform role that can decide Code-version requests. */
export type ApprovalApproverRole = "admin";
export type ApprovalRequesterKind = "assistant_turn" | "studio_app" | "code_version";
export type ApprovalStatus = "pending" | "approved" | "rejected" | "expired" | "cancelled" | "consumed";
export type ApprovalAssurance = "standard" | "confirm";

/**
 * `standard` when the person may remember the approval of this call: an Action with `approval: "rememberable"` whose
 * review names a scope for these arguments, a tool whose policy allows remembering, or a website. Otherwise `confirm`.
 */
export const approvalAssurance = (rememberable: boolean): ApprovalAssurance => (rememberable ? "standard" : "confirm");
/**
 * Hash the exact proposal. Resource-bound capability callers pass a NormalizedCapabilityCall,
 * so this equals capabilityCallDigest and a changed target or ref needs a new approval.
 * Other tools and historical app-wide calls retain their input-only digest.
 */
export const approvalArgsDigest = (input: unknown): string => capabilityRequestHash(input);
export const approvalReviewDigest = (review: CapabilityActionReviewData | null | undefined): string =>
  capabilityRequestHash(review ?? null);
export const approvalDecisionChannel = (input: {
  credentialKind?: RequestCredentialKind;
  actor?: RequestActor;
  client?: string | null;
}): ApprovalDecisionChannel =>
  input.client === APPROVAL_ACP_CLIENT
    ? "acp_bridge"
    : input.credentialKind === "session"
      ? isAppSessionActor(input.actor)
        ? "app_session"
        : "web_session"
      : (input.credentialKind ?? "invocation");
export const approvalScopeFromToolName = (name: string): { appId: string; action: string } => {
  const dot = name.indexOf(".");
  return dot < 0 ? { appId: "assistant", action: name } : { appId: name.slice(0, dot), action: name.slice(dot + 1) };
};

type ApprovalRequestBase = {
  appId: string;
  action: string;
  approvalScope?: string | null;
  sentence: string;
  review?: CapabilityActionReviewData | null;
  /** NormalizedCapabilityCall for resource-bound capabilities; ordinary arguments for other tools. */
  input: unknown;
  expiresInMs: number;
};
/** Existing Action requests keep their personal recipient and snapshot semantics. */
export type ActionApprovalRequestInput = ApprovalRequestBase & {
  kind?: "action";
  subjectId: string;
  requester: { kind: "assistant_turn"; ref: string; appId: string; title?: string | null };
  approverUserId: string;
  assurance: ApprovalAssurance;
};
/**
 * An immutable version review addressed to Cloud admins, independent of any chat. `input` must contain the owning
 * service's complete version binding (including source and bundle hashes); `review` is the proposed change snapshot.
 * `expiresInMs` is a finite owner-chosen wait; resubmitting an expired question needs a new requester reference.
 * The author can approve their own version only as the sole active human Cloud admin, with the explicit notice. Core owns the version state and installs a decision handler.
 */
export type CodeVersionApprovalRequestInput = ApprovalRequestBase & {
  kind: "code_version";
  requester: { kind: "code_version"; ref: string; appId: string; title?: string | null; href: string };
  approverRole: ApprovalApproverRole;
  authorUserId: string;
};
/** Input for the platform request service; omitting `kind` preserves the existing Action contract. */
export type ApprovalRequestInput = ActionApprovalRequestInput | CodeVersionApprovalRequestInput;
export type ApprovalRequest = {
  id: string;
  kind: ApprovalKind;
  appId: string;
  action: string;
  approvalScope: string | null;
  requesterKind: ApprovalRequesterKind;
  requesterRef: string;
  requesterAppId: string;
  requesterTitle: string | null;
  subjectId: string | null;
  approverUserId: string | null;
  approverRole: ApprovalApproverRole | null;
  authorUserId: string | null;
  decidedByUserId: string | null;
  /** True only for a winning self-approval under the sole-active-human-admin exception; copy to domain decision/events. */
  soleAdmin: boolean;
  requesterHref: string | null;
  assurance: ApprovalAssurance;
  sentence: string;
  details: CapabilityActionReviewData | null;
  argsDigest: string;
  reviewDigest: string;
  status: ApprovalStatus;
  decidedVia: ApprovalDecisionChannel | null;
  decidedDeviceId: string | null;
  approverAuthEpoch: string | null;
  decidedAt: Date | null;
  consumedAt: Date | null;
  createdAt: Date;
  expiresAt: Date;
};
// SQL aliases keep the public row shape identical for reads and locked transaction reads. A function, because a
// fragment built at import time would bind the default sql handle before a test can choose its database.
const columns = (compact = false) => sql`id, kind, sole_admin AS "soleAdmin", approver_role AS "approverRole",
  author_user_id AS "authorUserId", decided_by_user_id AS "decidedByUserId", requester_href AS "requesterHref", app_id AS "appId", action, approval_scope AS "approvalScope",
  requester_kind AS "requesterKind", requester_ref AS "requesterRef", requester_app_id AS "requesterAppId",
  requester_title AS "requesterTitle", subject_id AS "subjectId", approver_user_id AS "approverUserId",
  assurance, sentence, ${compact ? compactApprovalDetailsSql("approvals.requests") : sql`details`} AS details, args_digest AS "argsDigest", review_digest AS "reviewDigest", status,
  decided_device_id AS "decidedDeviceId", approver_auth_epoch::text AS "approverAuthEpoch",
  decided_via AS "decidedVia", decided_at AS "decidedAt", consumed_at AS "consumedAt",
  created_at AS "createdAt", expires_at AS "expiresAt"`;

/** Advisory notice for every Code decision surface. The winning decision rechecks sole-admin eligibility under locks. */
export const codeVersionSoleAdminNotice = async (
  request: ApprovalRequest,
  userId: string,
  authority: RequestAuthority,
  locale = "en",
  db: SQL = sql,
): Promise<string | null> => {
  const actor = approvalAdminActor(userId, authority);
  if (request.kind !== "code_version" || request.authorUserId !== userId || actor?.kind !== "user" || !actor.user.roles.includes("admin"))
    return null;
  return transaction(db, async (tx) => {
    if (!(await listApprovalAdminRecipients(tx, { userId, limit: 1 })).length) return null;
    return !(await hasOtherApprovalAdmin(tx, userId)) ? approvalMessages.resolve([locale]).t.soleAdminNotice : null;
  });
};

const transaction = <T>(db: SQL | undefined, run: (tx: SQL) => Promise<T>): Promise<T> => (db && db !== sql ? run(db) : sql.begin(run));

const lockDecider = async (tx: SQL, userId: string, deviceId: string | null) => {
  // User before device before request: sign-out everywhere updates the user first, then devices.
  const [user] = await tx<{ epoch: string }[]>`SELECT auth_epoch::text AS epoch FROM auth.users WHERE id=${userId}::uuid FOR SHARE`;
  const [device] =
    deviceId === null
      ? []
      : await tx`SELECT 1 FROM auth.app_devices
    WHERE id=${deviceId}::uuid AND user_id=${userId}::uuid AND revoked_at IS NULL FOR SHARE`;
  return { epoch: user?.epoch ?? null, deviceActive: !!device };
};

export type ApprovalRequestResult = { ok: true; id: string } | { ok: false; code: "CONFLICT" };
/**
 * Records the question once per requester reference. Asking again, for example after a worker restart, returns the
 * open request unchanged: its snapshot is what the person may already see, so a changed effect fails `consume` and
 * asks again instead of rebinding that decision. A reference whose request is decided, expired, or another person's
 * is a conflict.
 */
export const request = async (input: ApprovalRequestInput, db?: SQL): Promise<ApprovalRequestResult> => {
  const role = input.kind === "code_version";
  if (!role && input.requester.kind !== "assistant_turn") throw new TypeError("Studio approval admission is retired.");
  if (role && !CloudResourceHrefSchema.safeParse(input.requester.href).success)
    throw new TypeError("Approval requester href must be a same-origin path.");
  const recipient = role ? null : input.approverUserId;
  const subjectId = role ? null : input.subjectId;
  // Zero or less records a request that is already expired, such as a call that waited too long before the upgrade.
  if (role && (!Number.isFinite(input.expiresInMs) || !Number.isFinite(new Date(Date.now() + Math.max(0, input.expiresInMs)).getTime())))
    throw new TypeError("Code approval expiry must be finite and fit in a JavaScript Date.");
  const expiresInMs = role
    ? Math.max(0, input.expiresInMs)
    : Number.isNaN(input.expiresInMs)
      ? APPROVAL_MAX_WAIT_MS
      : Math.max(0, Math.min(input.expiresInMs, APPROVAL_MAX_WAIT_MS));
  return transaction(db, async (tx): Promise<ApprovalRequestResult> => {
    const [row] = await tx<{ id: string }[]>`
      INSERT INTO approvals.requests (app_id, action, approval_scope, requester_kind, requester_ref, requester_app_id,
        requester_title, subject_id, approver_user_id, approver_auth_epoch, assurance, sentence, details, args_digest, review_digest, expires_at,
        kind, approver_role, author_user_id, requester_href)
      VALUES (${input.appId}, ${input.action}, ${input.approvalScope ?? null}, ${input.requester.kind}, ${input.requester.ref},
        ${input.requester.appId}, ${input.requester.title ?? null}, ${subjectId}::uuid, ${recipient}::uuid,
        (SELECT auth_epoch FROM auth.users WHERE id=${recipient}::uuid), ${role ? "confirm" : input.assurance}, ${storableText(input.sentence)}, ${serializeReviewSnapshot(input.review ?? null)}::text::jsonb,
        ${approvalArgsDigest(input.input)}, ${approvalReviewDigest(input.review)}, now() + (${expiresInMs} * interval '1 millisecond'),
        ${input.kind ?? "action"}, ${role ? input.approverRole : null}, ${role ? input.authorUserId : null}::uuid, ${role ? input.requester.href : null})
      ON CONFLICT (requester_kind, requester_ref) DO NOTHING
      RETURNING id
    `;
    if (row) return { ok: true, id: row.id };
    const [open] = await tx<{ id: string }[]>`SELECT id FROM approvals.requests
      WHERE requester_kind=${input.requester.kind} AND requester_ref=${input.requester.ref}
        AND status='pending' AND expires_at > now() AND subject_id IS NOT DISTINCT FROM ${subjectId}::uuid
        AND kind=${input.kind ?? "action"} AND app_id=${input.appId} AND action=${input.action}
        AND ((${role} AND approver_role='admin' AND author_user_id=${role ? input.authorUserId : null}::uuid
          AND args_digest=${approvalArgsDigest(input.input)} AND review_digest=${approvalReviewDigest(input.review)})
          OR (NOT ${role} AND approver_auth_epoch=(SELECT auth_epoch FROM auth.users WHERE id=${recipient}::uuid)
            AND approver_user_id=${recipient}::uuid))`;
    return open ? { ok: true, id: open.id } : { ok: false, code: "CONFLICT" };
  });
};

/** Postgres text holds no NUL; an app's words may. The sentence keeps every other character as it was. */
const storableText = (value: string) => value.replaceAll("\u0000", "\uFFFD");

/** Read the recorded snapshot for trusted server-side callers; HTTP readers must check the recipient. */
export const get = async (id: string, db?: SQL, compactReview = false): Promise<ApprovalRequest | null> =>
  transaction(db, async (tx) => {
    const [row] = await tx<ApprovalRequest[]>`SELECT ${columns(compactReview)} FROM approvals.requests WHERE id=${id}::uuid`;
    return row
      ? {
          ...row,
          details:
            row.details === null
              ? null
              : CapabilityActionReviewPresentationSchema.parse(presentReview(restoreReviewSnapshot(row.details), compactReview)),
        }
      : null;
  });

export type ApprovalDecisionResult =
  | { ok: true; status: ApprovalStatus; replay: boolean }
  | {
      ok: false;
      code:
        | "REVIEW_CHANGED"
        | "REVIEW_OUTDATED"
        | "EXPIRED"
        | "NOT_FOUND"
        | "REJECT_ONLY"
        | "SELF_APPROVAL"
        | "UNAVAILABLE"
        | "NOT_REMEMBERABLE"
        | "REAUTHENTICATE"
        | "BUSY";
    }
  | { ok: false; code: "ALREADY_DECIDED"; status: ApprovalStatus };
/** A kind owner refuses a stale/invalid review. The transaction rolls back; transports return a visible conflict.
 * Throw only after resolving the request recipient; never include private source or payloads in the message.
 */
export class ApprovalDecisionConflictError<C extends string = string> extends Error {
  constructor(
    readonly code: C,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}
/**
 * A kind owner updates its durable domain decision in the same transaction as the platform decision. Throwing rolls
 * back both writes. Called exactly once for the winning decision, never on replay. No external effects belong here.
 * Copy `request.soleAdmin` into the domain decision and events; the platform approval rule alone decides the self-approval exception.
 */
export type ApprovalDecisionHandler = (tx: SQL, request: ApprovalRequest, actor: ApprovalDecisionActor, detail?: unknown) => Promise<void>;
/** Kind-owned decision data is passive JSON, bounded by the ordinary capability review budget. */
export const APPROVAL_DECISION_DETAIL_BYTES = CAPABILITY_MAX_REVIEW_BYTES;
const decisionDetail = z
  .json()
  .refine((value) => Buffer.byteLength(JSON.stringify(value)) <= APPROVAL_DECISION_DETAIL_BYTES, "Decision detail is too large.");
/** A person and their credential channel. Role decisions require request authority, or an active Cloud Login device. */
export type ApprovalDecisionActor = { userId: string; via: ApprovalDecisionChannel; deviceId?: string; authority?: RequestAuthority };
const decisionHandlers = new Map<"code_version", ApprovalDecisionHandler>();
/**
 * Install the Code version owner's transactional transition during service startup. Returns a disposer for tests
 * and shutdown. Role decisions fail closed with `UNAVAILABLE` until the owner is installed.
 */
export const registerApprovalDecisionHandler = (kind: "code_version", handler: ApprovalDecisionHandler): (() => void) => {
  if (decisionHandlers.has(kind)) throw new Error(`Approval decision handler already installed: ${kind}`);
  decisionHandlers.set(kind, handler);
  return () => {
    if (decisionHandlers.get(kind) === handler) decisionHandlers.delete(kind);
  };
};
/** Decide once under the current recipient policy, recording the decider and the owner's transition atomically. */
export const decide = async (
  id: string,
  decision: { approved: boolean; remember?: "chat" | "always"; digest?: string; detail?: unknown },
  actor: ApprovalDecisionActor,
  db?: SQL,
): Promise<ApprovalDecisionResult> => {
  const detail = decision.detail === undefined ? undefined : decisionDetail.parse(decision.detail);
  const result = await transaction(db, async (tx): Promise<ApprovalDecisionResult> => {
    // Inspect the immutable recipient before locking. A self-approval locks the full admin population first,
    // before user/device/request locks, so concurrent promotion wins without a lock-upgrade deadlock.
    const [recipient] = await tx<
      { kind: ApprovalKind; authorUserId: string | null; status: ApprovalStatus }[]
    >`SELECT kind, author_user_id AS "authorUserId", status FROM approvals.requests
      WHERE id=${id}::uuid AND (approver_user_id=${actor.userId}::uuid OR approver_role='admin')`;
    if (!recipient) return { ok: false, code: "NOT_FOUND" };
    const role = recipient.kind === "code_version";
    const selfApproval = role && decision.approved && recipient.authorUserId === actor.userId && recipient.status === "pending";
    if (selfApproval) {
      // Reject ineligible callers before taking population-wide locks; durable checks still run below.
      const candidate =
        actor.via === "cloud_login"
          ? await getUser({ id: actor.userId }, { db: tx })
          : actor.authority
            ? userFromActor(approvalAdminActor(actor.userId, actor.authority) ?? undefined)
            : null;
      if (!candidate?.roles.includes("admin")) return { ok: false, code: "NOT_FOUND" };
      const population = await lockCodeAdminPopulation(tx, actor.userId);
      if (population !== "locked") return { ok: false, code: population === "busy" ? "BUSY" : "SELF_APPROVAL" };
    }
    const decider = await lockDecider(tx, actor.userId, actor.deviceId ?? null);
    if (decider.epoch === null || (actor.deviceId !== undefined && !decider.deviceActive)) return { ok: false, code: "NOT_FOUND" };
    if (role) {
      if (actor.via === "cloud_login" && !actor.deviceId) return { ok: false, code: "NOT_FOUND" };
      const context =
        actor.via === "cloud_login"
          ? { kind: "cloud_login" as const }
          : actor.authority
            ? { kind: "request" as const, authority: actor.authority }
            : undefined;
      if (!(await hasApprovalRoleAccess(actor.userId, context, tx))) return { ok: false, code: "NOT_FOUND" };
    }
    const [row] = await tx<ApprovalRequest[]>`SELECT ${columns()} FROM approvals.requests
      WHERE id=${id}::uuid AND (approver_user_id=${actor.userId}::uuid OR approver_role='admin') FOR UPDATE`;
    if (!row) return { ok: false, code: "NOT_FOUND" };
    if (!role && decision.approved && row.status === "pending") {
      if (reviewNeedsRenewal(row.details)) return { ok: false, code: "REVIEW_OUTDATED" };
      const details = restoreReviewSnapshot(row.details);
      const edited = !!details && typeof details === "object" && "editedFields" in details;
      if ((decision.digest !== undefined || edited) && decision.digest !== row.reviewDigest) return { ok: false, code: "REVIEW_CHANGED" };
    }
    let soleAdmin = false;
    if (role) {
      if (decision.remember) return { ok: false, code: "NOT_REMEMBERABLE" };
      if (decision.approved && row.authorUserId === actor.userId && row.status === "pending") {
        if (!selfApproval || (await hasOtherApprovalAdmin(tx, actor.userId))) return { ok: false, code: "SELF_APPROVAL" };
        if (actor.via !== "cloud_login") {
          const proof = actor.authority?.credentialProof;
          if (proof?.kind !== "session" || proof.userId !== actor.userId) return { ok: false, code: "REAUTHENTICATE" };
          try {
            await requireConfirmedBrowserSignIn(tx, { userId: actor.userId, sid: proof.sid }, (code) => {
              throw new ConfirmedBrowserSignInError(code);
            });
          } catch (error) {
            if (error instanceof ConfirmedBrowserSignInError) return { ok: false, code: "REAUTHENTICATE" };
            throw error;
          }
        }
        soleAdmin = true;
      }
    }
    const handler = role ? decisionHandlers.get("code_version") : undefined;
    const rejectOnly = decision.approved && row.assurance === "confirm" && actor.via === "acp_bridge";
    const status = decision.approved ? "approved" : "rejected";
    const unavailable = role && !handler;
    const [won] =
      rejectOnly || unavailable
        ? []
        : await tx<ApprovalRequest[]>`
      UPDATE approvals.requests SET status=${status}, decided_via=${actor.via}, decided_device_id=${actor.deviceId ?? null}::uuid, decided_at=now(),
        sole_admin=${soleAdmin}, decided_by_user_id=${actor.userId}::uuid, approver_auth_epoch=${decider.epoch}::bigint
      WHERE id=${id}::uuid AND status='pending' AND expires_at > now()
        AND (${role} OR (approver_user_id=${actor.userId}::uuid AND approver_auth_epoch=${decider.epoch}::bigint))
      RETURNING ${columns()}
    `;
    if (won) {
      await handler?.(
        tx,
        {
          ...won,
          details:
            won.details === null
              ? null
              : CapabilityActionReviewPresentationSchema.parse(presentReview(restoreReviewSnapshot(won.details), true)),
        },
        actor,
        detail,
      );
      await audit.record(
        {
          action: decision.approved ? "auth.action.approve" : "auth.action.deny",
          outcome: "allowed",
          actor: { userId: actor.userId },
          target: { type: "approval_request", id, label: `${won.appId}.${won.action}` },
          metadata: {
            kind: won.kind,
            ...(won.kind === "code_version" ? { soleAdmin: won.soleAdmin } : {}),
            ...(won.soleAdmin ? { reason: "self_approved_sole_admin" } : {}),
            appId: won.appId,
            action: won.action,
            assurance: won.assurance,
            decidedVia: actor.via,
            ...(actor.deviceId !== undefined ? { deviceId: actor.deviceId } : {}),
            requesterKind: won.requesterKind,
            requesterAppId: won.requesterAppId,
          },
        },
        tx,
      );
      return { ok: true, status, replay: false };
    }
    if (row.status === "pending") {
      const [expired] = await tx<{ id: string }[]>`UPDATE approvals.requests SET status='expired'
        WHERE id=${id}::uuid AND status='pending'
          AND (expires_at <= now() OR (kind='action' AND approver_auth_epoch IS DISTINCT FROM ${decider.epoch}::bigint)) RETURNING id`;
      return { ok: false, code: expired ? "EXPIRED" : unavailable ? "UNAVAILABLE" : rejectOnly ? "REJECT_ONLY" : "EXPIRED" };
    }
    if (
      (decision.approved && (row.status === "approved" || row.status === "consumed")) ||
      (!decision.approved && row.status === "rejected")
    )
      return { ok: true, status: row.status, replay: true };
    return { ok: false, code: "ALREADY_DECIDED", status: row.status };
  });
  // An explicitly supplied transaction belongs to the caller: it publishes after its own commit.
  if (!db && ((result.ok && !result.replay) || (!result.ok && result.code === "EXPIRED"))) approvalDecisionHints.publish(id);
  return result;
};

export type ApprovalConsumeResult =
  | { ok: true }
  | { ok: false; code: "NOT_FOUND" | "NOT_APPROVED" | "ALREADY_CONSUMED" | "INPUT_CHANGED" | "REVIEW_CHANGED" | "REVOKED" };
/** Consume one personal Action approval; Code-version transitions belong to their version service, never chat consent. */
export const consume = async (
  id: string,
  input: { input: unknown; review: CapabilityActionReviewData | null; requester: { kind: ApprovalRequesterKind; ref: string } },
  db?: SQL,
): Promise<ApprovalConsumeResult> => {
  const argsDigest = approvalArgsDigest(input.input),
    reviewDigest = approvalReviewDigest(input.review);
  return transaction(db, async (tx): Promise<ApprovalConsumeResult> => {
    const [initial] = await tx<ApprovalRequest[]>`SELECT ${columns()} FROM approvals.requests
      WHERE id=${id}::uuid AND requester_kind=${input.requester.kind} AND requester_ref=${input.requester.ref}`;
    if (!initial || initial.kind !== "action" || !initial.approverUserId) return { ok: false, code: "NOT_FOUND" };
    if (initial.status === "consumed") return { ok: false, code: "ALREADY_CONSUMED" };
    if (initial.status !== "approved") return { ok: false, code: "NOT_APPROVED" };
    const decider = await lockDecider(tx, initial.approverUserId, initial.decidedDeviceId);
    const [row] = await tx<ApprovalRequest[]>`SELECT ${columns()} FROM approvals.requests
      WHERE id=${id}::uuid AND requester_kind=${input.requester.kind} AND requester_ref=${input.requester.ref} FOR UPDATE`;
    if (!row) return { ok: false, code: "NOT_FOUND" };
    if (row.status === "consumed") return { ok: false, code: "ALREADY_CONSUMED" };
    if (row.status !== "approved") return { ok: false, code: "NOT_APPROVED" };
    if (
      (row.decidedVia === "cloud_login" && row.decidedDeviceId === null) ||
      (row.decidedDeviceId !== null && !decider.deviceActive) ||
      row.approverAuthEpoch === null ||
      row.approverAuthEpoch !== decider.epoch
    ) {
      await tx`UPDATE approvals.requests SET status='cancelled' WHERE id=${id}::uuid AND status='approved'`;
      return { ok: false, code: "REVOKED" };
    }
    if (row.argsDigest !== argsDigest || row.reviewDigest !== reviewDigest) {
      await tx`UPDATE approvals.requests SET status='cancelled' WHERE id=${id}::uuid AND status='approved'`;
      return { ok: false, code: row.argsDigest !== argsDigest ? "INPUT_CHANGED" : "REVIEW_CHANGED" };
    }
    await tx`UPDATE approvals.requests SET status='consumed', consumed_at=now() WHERE id=${id}::uuid AND status='approved'
      AND requester_kind=${input.requester.kind} AND requester_ref=${input.requester.ref}
      AND args_digest=${argsDigest} AND review_digest=${reviewDigest}`;
    return { ok: true };
  });
};

export const cancel = async (ids: string[], db?: SQL): Promise<void> => {
  if (!ids.length) return;
  await transaction(db, async (tx) => {
    await tx`UPDATE approvals.requests SET status='cancelled' WHERE id=ANY(${toPgTextArray(ids)}::uuid[]) AND status IN ('pending','approved')`;
  });
};

export const pruneApprovalRequests = async (before: Date): Promise<number> => {
  let total = 0;
  let deleted: number;
  do {
    const result = await sql`WITH expired AS (SELECT id FROM approvals.requests WHERE expires_at < ${before} LIMIT 5000)
      DELETE FROM approvals.requests request USING expired WHERE request.id=expired.id`;
    deleted = result.count;
    total += deleted;
  } while (deleted === 5000);
  return total;
};

export const approvals = { request, get, decide, consume, cancel };
