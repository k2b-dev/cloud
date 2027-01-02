import { Hono } from "hono";
import { describeRoute } from "hono-openapi";
import { serviceAccountOwnerWord, usesOwnerRights } from "../access/service-account-facts";
import { ErrorResponseSchema, type RequestIdentity, RequestIdentitySchema } from "../contracts/shared";
import { type AuthContext, auth, jsonResponse, requiresAuth } from "../server";

/** Self identity, independent of user-only /me and OAuth userinfo. */
export const identityRoutes = new Hono<AuthContext>().get(
  "/",
  auth.requireRole("authenticated"),
  auth.requireOAuthScope("read", "write", "admin"),
  describeRoute({
    tags: ["Identity"],
    summary: "Read the authenticated request identity",
    description:
      "Returns only the current actor's kind, ID and name. For a service account it also says whose account it is, and whether it acts with all rights of its person.",
    ...requiresAuth,
    responses: {
      200: jsonResponse(RequestIdentitySchema, "Current request identity"),
      401: jsonResponse(ErrorResponseSchema, "Authentication required"),
      403: jsonResponse(ErrorResponseSchema, "Cloud OAuth scope required"),
    },
  }),
  (c) => {
    const actor = c.get("actor");
    const identity: RequestIdentity =
      actor.kind === "user"
        ? { kind: "user", id: actor.user.id, name: actor.user.displayName || actor.user.uid }
        : {
            kind: "service_account",
            id: actor.serviceAccount.id,
            name: actor.serviceAccount.name,
            serviceAccountOwner: serviceAccountOwnerWord(actor.serviceAccount),
            serviceAccountAccess: usesOwnerRights(actor.serviceAccount) ? "owner" : "own",
          };
    return c.json(identity, 200, { "cache-control": "private, no-store" });
  },
);
