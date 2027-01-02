import { AdminApiKeySchema, AdminServiceAccountOwnerKindSchema } from "@k2b/cloud/contracts";
import { type AuthContext, auth, getLocale, jsonResponse, requiresAdmin, respond, v } from "@k2b/cloud/server";
import { serviceAccountCredentials } from "@k2b/cloud/services";
import { ok } from "@k2b/stdlib";
import { Hono } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import {
  createPagination,
  ErrorResponseSchema,
  MessageResponseSchema,
  PaginationQuerySchema,
  PaginationResponseSchema,
  parsePagination,
} from "@/contracts";
import { expectPerson } from "@/shared/actor";
import { accountsApiMessages } from "./messages";

const CredentialStatusSchema = z.enum(["active", "revoked"]);
const CredentialIdParamSchema = z.object({ id: z.uuid() });

const ServiceAccountCredentialsListResponseSchema = z.object({
  credentials: z.array(AdminApiKeySchema),
  pagination: PaginationResponseSchema,
});

const QuerySchema = z
  .object({
    ...PaginationQuerySchema.shape,
    search: z.string().trim().max(200).optional(),
    owner: AdminServiceAccountOwnerKindSchema.optional(),
    status: CredentialStatusSchema.optional(),
    userId: z.uuid().optional(),
    serviceAccountId: z.uuid().optional(),
  })
  // An older filter such as `kind` must fail. Ignored, it would answer with the keys of all accounts.
  .strict();

const app = new Hono<AuthContext>()
  .use(auth.requireRole("admin"))
  .get(
    "/",
    describeRoute({
      tags: ["Service Accounts"],
      summary: "List service account API keys",
      description:
        "The keys of all accounts of people, objects, apps and the organization, each with its account and the owner of the account.",
      ...requiresAdmin,
      responses: {
        200: jsonResponse(ServiceAccountCredentialsListResponseSchema, "Paginated service account credentials"),
        401: jsonResponse(ErrorResponseSchema, "Authentication required"),
        403: jsonResponse(ErrorResponseSchema, "Admin access required"),
      },
    }),
    v("query", QuerySchema),
    async (c) => {
      const query = c.req.valid("query");
      const pagination = parsePagination(query);
      const credentialsPage = await serviceAccountCredentials.listOverview({
        pagination: { page: pagination.page, perPage: pagination.perPage },
        filter: {
          search: query.search,
          owner: query.owner,
          ownAccountsOfPeople: "include",
          credentialStatus: query.status,
          userId: query.userId,
          serviceAccountId: query.serviceAccountId,
        },
      });

      return respond(
        c,
        ok({
          credentials: credentialsPage.items.map(serviceAccountCredentials.adminApiKey),
          pagination: createPagination(pagination, credentialsPage.total),
        }),
      );
    },
  )
  .delete(
    "/credentials/:id",
    auth.requireOAuthScope("write", "admin"),
    describeRoute({
      tags: ["Service Accounts"],
      summary: "Revoke a service account API key",
      description: "Revoke an active service-account API key. Revoked keys are retained for audit and observability.",
      ...requiresAdmin,
      responses: {
        200: jsonResponse(MessageResponseSchema, "API key revoked"),
        401: jsonResponse(ErrorResponseSchema, "Authentication required"),
        403: jsonResponse(ErrorResponseSchema, "Admin access required"),
        404: jsonResponse(ErrorResponseSchema, "API key not found"),
      },
    }),
    v("param", CredentialIdParamSchema),
    async (c) => {
      const result = await serviceAccountCredentials.revoke({
        credentialId: c.req.valid("param").id,
        actor: expectPerson(c),
      });
      if (!result.ok) return respond(c, result);
      return respond(c, ok({ message: accountsApiMessages(getLocale(c)).apiKeyRevoked }));
    },
  );

export default app;
