import type { CapabilityExecutionContext } from "@k2b/cloud/contracts";
import type { AuthContext } from "@k2b/cloud/server";
import { err } from "@k2b/stdlib";
import type { Context } from "hono";
import type { UserFilesCall, Via } from "./service/activity";
import { FilesError } from "./service/errors";
import { filesRequestActor, hasNoStorage } from "./service/machine-access";

/**
 * Cloud's own limit. Files keeps the ID and can write the audit entry of an operation in a later request. A shorter limit
 * would cut the ending that Cloud adds for a service account, and the audit log takes only a whole ending off.
 */
const REQUEST_ID_LENGTH = 200;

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
  const requestId = c.req.header("x-request-id")?.slice(0, REQUEST_ID_LENGTH) ?? delegation?.requestId ?? null;
  return {
    kind: "user",
    actor: filesRequestActor(actor, requestId),
    accessSubject: c.get("accessSubject"),
    via,
    requestId,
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
