import type { CapabilityExecutionContext } from "@k2b/cloud/contracts";
import type { AuthContext, RequestActor } from "@k2b/cloud/server";
import { err } from "@k2b/stdlib";
import type { Context } from "hono";
import type { UserFilesCall, Via } from "./service/activity";
import { FilesError } from "./service/errors";
import { filesRequestActor } from "./service/machine-access";

/**
 * Files stores nothing for an object or an app: no storage, favorites, recent files, shares or templates. Its key may
 * sign in, but gets nothing here. Code of an object is no key: it uses what was shared with it. An account that does
 * not say who owns it gets nothing either.
 */
export const hasNoStorage = (actor: RequestActor): boolean => {
  if (actor.kind !== "service_account") return false;
  const { owner, managedBy } = actor.serviceAccount;
  if (managedBy?.appId === "core" && managedBy.for?.type === "core.code") return false;
  return owner?.kind !== "person" && owner?.kind !== "organization";
};

export function requestCall(c: Pick<Context<AuthContext>, "get" | "req">): UserFilesCall {
  const actor = c.get("actor");
  if (hasNoStorage(actor)) throw new FilesError("forbidden", 403);
  const delegation = actor.delegation;
  let via: Via;
  if (delegation?.kind === "invocation") via = delegation.mandateId || delegation.workloadType ? "agent" : `app:${delegation.callingAppId}`;
  else if (c.get("credentialKind") === "session")
    via = c.get("sessionKind") === "app" || (actor.kind === "user" && actor.sessionKind === "app") ? "app" : "web";
  // CLI stays api until the platform forwards the OAuth client identity.
  else via = "api";
  return {
    kind: "user",
    actor: filesRequestActor(actor, c.req.header("x-request-id")?.slice(0, 64) ?? delegation?.requestId ?? null),
    accessSubject: c.get("accessSubject"),
    via,
    requestId: c.req.header("x-request-id")?.slice(0, 64) ?? delegation?.requestId ?? null,
    invocationId: delegation?.invocationId ?? null,
    callingApp: delegation?.callingAppId ?? null,
    origin: null,
  };
}

export function capabilityCall(c: CapabilityExecutionContext): UserFilesCall {
  if (hasNoStorage(c.actor)) throw err.forbidden("No Files storage binding.");
  const delegation = c.actor.delegation;
  return {
    kind: "user",
    actor: filesRequestActor(c.actor, c.requestId),
    accessSubject: c.accessSubject,
    via:
      c.origin === "assistant" || delegation?.mandateId || delegation?.workloadType
        ? "agent"
        : delegation
          ? `app:${delegation.callingAppId}`
          : "api",
    requestId: c.requestId,
    origin: c.origin,
    invocationId: delegation?.invocationId ?? null,
    callingApp: delegation?.callingAppId ?? null,
  };
}
