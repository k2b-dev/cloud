import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { type DescribeRouteOptions, describeRoute } from "hono-openapi";
import { z } from "zod";
import { CLOUD_RESOURCE_ID_MAX_LENGTH } from "../contracts/capabilities";
import { OBJECT_SERVICE_ACCOUNT_LEVELS, type ObjectServiceAccountLevel } from "../contracts/object-service-accounts";
import { ErrorResponseSchema } from "../contracts/shared";
import { type AuthContext, auth, getLocale, jsonResponse, requiresAuth, respond, v } from "../server";
import { objectServiceAccountAccess } from "../services/object-service-account-access";
import type { ObjectServiceAccountCaller, ObjectServiceAccountType } from "../services/object-service-account-grants";

const BODY_MAX_BYTES = 4096;

const AccessSchema = z.object({
  level: z
    .enum(OBJECT_SERVICE_ACCOUNT_LEVELS)
    .nullable()
    .describe(
      "The level that the account has at the object itself, or null. It can still reach the object another way, for example through a group.",
    ),
});
/** `access` is no id of an account, so no route for the accounts of the object has the same path. */
const PATH = "/:objectId/access/:accountId";
const Params = z.object({ objectId: z.string().min(1).max(CLOUD_RESOURCE_ID_MAX_LENGTH), accountId: z.uuid() });

const responses = {
  200: jsonResponse(AccessSchema, "The level at the object itself"),
  401: jsonResponse(ErrorResponseSchema, "Nobody is signed in"),
  403: jsonResponse(
    ErrorResponseSchema,
    "The caller is a program or an agent, or a person who does not manage the object. Or the account belongs to another person, has ended or does not exist (ACCOUNT_NOT_AVAILABLE)",
  ),
  404: jsonResponse(ErrorResponseSchema, "The object does not exist, or the caller may not see it"),
  409: jsonResponse(ErrorResponseSchema, "Something changed at the same time. Try again"),
};

/**
 * The access of an account that belongs somewhere else, for a type that keeps grants. Mount them behind the routes for the
 * accounts of the object: sign-in, rate limit and headers are theirs.
 */
export const createObjectServiceAccountAccessRoutes = (type: ObjectServiceAccountType) => {
  const LevelInput = z.object({ level: z.enum(type.levels as [ObjectServiceAccountLevel, ...ObjectServiceAccountLevel[]]) }).strict();
  const describe = (summary: string, description: string, answers: DescribeRouteOptions["responses"] = responses) =>
    describeRoute({
      tags: ["Service accounts"],
      summary: `${summary} (${type.localType})`,
      description,
      ...requiresAuth,
      responses: answers,
    });
  const caller = (c: Parameters<typeof auth.getAuthority>[0]): ObjectServiceAccountCaller => ({
    authority: auth.getAuthority(c),
    locale: getLocale(c),
    requestId: c.req.header("x-request-id"),
  });

  return new Hono<AuthContext>()
    .get(
      PATH,
      describe("Read the access of a service account", "Only for a person who manages the object and acts themselves."),
      v("param", Params),
      async (c) => {
        const { objectId, accountId } = c.req.valid("param");
        return respond(c, objectServiceAccountAccess.read(type, objectId, accountId, caller(c)));
      },
    )
    .put(
      PATH,
      describe(
        "Give a service account access",
        "Gives an existing account from elsewhere exactly this level at the object. The same request again changes nothing. Only for a person who manages the object and acts themselves.",
        { ...responses, 400: jsonResponse(ErrorResponseSchema, "Invalid input, or this account cannot get this level") },
      ),
      bodyLimit({ maxSize: BODY_MAX_BYTES }),
      v("param", Params),
      v("json", LevelInput),
      async (c) => {
        const { objectId, accountId } = c.req.valid("param");
        return respond(c, objectServiceAccountAccess.set(type, objectId, accountId, caller(c), c.req.valid("json").level));
      },
    )
    .delete(
      PATH,
      describe(
        "Take the access of a service account away",
        "The account itself stays. This also works for the account of another person that has a level at the object itself. Only for a person who manages the object and acts themselves.",
        { ...responses, 400: jsonResponse(ErrorResponseSchema, "Invalid input, or the account belongs to this object") },
      ),
      v("param", Params),
      async (c) => {
        const { objectId, accountId } = c.req.valid("param");
        return respond(c, objectServiceAccountAccess.remove(type, objectId, accountId, caller(c)));
      },
    );
};
