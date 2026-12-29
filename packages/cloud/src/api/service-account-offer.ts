import { err, fail, ok, type Result, type ServiceError } from "@k2b/stdlib";
import { Hono } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import { getApp, getCapability } from "../_internal/registry";
import { CapabilityQualifiedIdSchema, cloudResourceRefAppId } from "../contracts/capabilities";
import { OBJECT_SERVICE_ACCOUNT_LEVELS } from "../contracts/object-service-accounts";
import { ErrorResponseSchema } from "../contracts/shared";
import { type AuthContext, auth, jsonResponse, type RequestAuthority, requiresAuth, respond, v } from "../server";
import { discoverableApps } from "../services/app-discovery";
import { objectServiceAccountsPath } from "./object-service-accounts";

const OfferSchema = z.object({
  path: z.string().describe("Where the application answers for the service accounts of this type. The ID of the object follows."),
  levels: z.array(z.enum(OBJECT_SERVICE_ACCOUNT_LEVELS)).min(1).describe("The levels that people can choose for an account."),
});
type Offer = z.infer<typeof OfferSchema>;

const unknownType = (type: string): ServiceError => ({
  code: "RESOURCE_TYPE_UNKNOWN",
  status: 404,
  message: `No running application has the type "${type}".`,
});
const notOffered = (type: string): ServiceError => ({
  code: "SERVICE_ACCOUNTS_NOT_OFFERED",
  status: 404,
  message: `Objects of the type "${type}" cannot have service accounts.`,
});

/** An application that the caller cannot use answers like one that does not exist. */
export const findServiceAccountOffer = async (
  type: string,
  authority: RequestAuthority,
  { appOf = getApp, capabilityOf = getCapability, usable = discoverableApps } = {},
): Promise<Result<Offer>> => {
  const appId = cloudResourceRefAppId({ type, id: "any" });
  const app = await appOf(appId);
  if (!app || (await usable(authority, [app])).length === 0) return fail(unknownType(type));
  const localType = type.slice(appId.length + 1);
  const manifest = (await capabilityOf(appId))?.manifest;
  if (!manifest?.types.some((known) => known.localId === localType)) return fail(unknownType(type));
  const levels = manifest.resourceTypes?.find((model) => model.type === localType)?.serviceAccountLevels;
  return levels ? ok({ path: `${objectServiceAccountsPath(app)}/${localType}`, levels }) : fail(notOffered(type));
};

/**
 * Where the service accounts of a type are, for the section and for `cld`: both know the type of an object, and only the
 * registry knows the prefix of its application. The requests themselves go straight to the application.
 */
export const createServiceAccountOfferRoutes = (find = findServiceAccountOffer) =>
  new Hono<AuthContext>().get(
    "/types/:type/service-accounts",
    describeRoute({
      tags: ["Service accounts"],
      summary: "Find the service accounts of a type",
      description: "Answers where the application of this type manages service accounts and which levels it offers.",
      ...requiresAuth,
      responses: {
        200: jsonResponse(OfferSchema, "The type offers service accounts"),
        401: jsonResponse(ErrorResponseSchema, "Nobody is signed in"),
        404: jsonResponse(ErrorResponseSchema, "No running application has this type, or its objects cannot have service accounts"),
        503: jsonResponse(ErrorResponseSchema, "The list of applications is not available"),
      },
    }),
    auth.requireRole("authenticated"),
    v("param", z.object({ type: CapabilityQualifiedIdSchema })),
    async (c) => {
      const found = await find(c.req.valid("param").type, auth.getAuthority(c)).catch(() =>
        fail(err.unavailable("The list of applications is not available. Try again.")),
      );
      return respond(c, found);
    },
  );
