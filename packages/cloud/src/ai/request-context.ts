import type { Context } from "hono";
import { userFromActor } from "../server/actor";
import { type ApiErrorResponse, respond } from "../server/api";
import { type AuthContext, auth, type RequestActor, type RequestAuthority } from "../server/middleware/auth";
import { err, fail } from "../server/services";
import type { AiToolApprovalChangeContext, AiToolApprovalContext } from "./approvals";
import { personalAiModelPolicy } from "./personal-agent";
import type { AiModelPolicy } from "./types";

/** Everything a resolved, authorized request needs to run against the shared runtime. */
export type AiChatRequestContext = {
  actor: RequestActor;
  /** Who asks for a chat. */
  authority: RequestAuthority;
  /** The person who acts, or for whom a program acts. */
  userId: string;
  modelPolicy: AiModelPolicy;
  toolApprovalContext: AiToolApprovalContext;
  toolApprovalChangeContext: AiToolApprovalChangeContext;
  /**
   * A person in a signed-in session, not `cld`, an API key, or another delegated credential. This includes a session of
   * the mobile app; its actor carries `sessionKind: "app"`.
   */
  signedInSession: boolean;
};

export const resolveAiChatRequestContext = async <T extends AuthContext>(
  c: Context<T>,
): Promise<AiChatRequestContext | ApiErrorResponse> => {
  const actor = c.get("actor");
  const user = userFromActor(actor);
  if (!user) return respond(c, fail(err.forbidden("AI conversations require a user-backed actor.")));
  return {
    actor,
    authority: auth.getAuthority(c),
    userId: user.id,
    modelPolicy: personalAiModelPolicy,
    toolApprovalContext: { actorUserId: user.id },
    toolApprovalChangeContext: {
      actorUserId: user.id,
      actor,
      requestId: c.req.header("x-request-id") ?? null,
    },
    signedInSession: actor.kind === "user" && !actor.delegation && c.get("credentialKind") === "session",
  };
};
