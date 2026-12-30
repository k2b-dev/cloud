import { fail, ok } from "@k2b/stdlib";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import { listApps } from "../_internal/registry";
import { isOrganizationAccount } from "../access/service-account-facts";
import { AdminApiKeySchema, AdminServiceAccountSchema } from "../contracts/admin-service-accounts";
import { CapabilityAppIdSchema } from "../contracts/capabilities";
import { SaveServiceAccountAvatarSchema } from "../contracts/profile";
import { ServiceAccountStatusSchema } from "../contracts/shared";
import { type AuthContext, auth, err, jsonResponse, respond, v } from "../server";
import { noTransform } from "../server/middleware/no-transform";
import { clearServiceAccountAvatar, getServiceAccountAvatarState, updateServiceAccountAvatar } from "../services/accounts/avatar";
import { audit } from "../services/audit";
import { getIdentitySigningKeyStatus, identityMetrics, revokeIdentitySigningKey, rewrapIdentitySigningKeys } from "../services/identity";
import { WORKLOAD_SCOPES } from "../services/identity/workload-auth";
import { mandateMetrics, mandates } from "../services/mandates";
import { adminApiKey, serviceAccountCredentials } from "../services/service-account-credentials";
import { administeredElsewhere, serviceAccounts } from "../services/service-accounts";

const WorkloadCredentialInputSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    scopes: z
      .array(z.enum(WORKLOAD_SCOPES))
      .min(1)
      .max(WORKLOAD_SCOPES.length)
      .refine((scopes) => new Set(scopes).size === scopes.length, "Scopes must be unique"),
    expiresAt: z.iso.datetime().nullable().optional(),
  })
  .strict();

const WorkloadAppParamsSchema = z.object({ appId: CapabilityAppIdSchema }).strict();
const WorkloadCredentialParamsSchema = WorkloadAppParamsSchema.extend({ credentialId: z.uuid() }).strict();
const WorkloadCredentialListQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    perPage: z.coerce.number().int().min(1).max(500).default(100),
  })
  .strict();
const MandateListQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    perPage: z.coerce.number().int().min(1).max(100).default(50),
    ownerAppId: CapabilityAppIdSchema.optional(),
    state: z.enum(["active", "paused", "revoked"]).optional(),
  })
  .strict();

const ServiceAccountParamsSchema = z.object({ id: z.uuid() }).strict();
const ServiceAccountListQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    perPage: z.coerce.number().int().min(1).max(500).default(100),
    status: ServiceAccountStatusSchema.optional(),
    search: z.string().trim().max(200).optional(),
  })
  .strict();
const ServiceAccountPageSchema = z.object({
  items: z.array(AdminServiceAccountSchema),
  page: z.number().int(),
  perPage: z.number().int(),
  total: z.number().int(),
  hasNext: z.boolean(),
});
const ServiceAccountInputSchema = z.object({ name: z.string().trim().min(1).max(120) }).strict();
const ServiceAccountStatusInputSchema = z.object({ status: z.enum(["active", "disabled"]) }).strict();
const ServiceAccountApiKeyInputSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    expiresAt: z.iso.datetime().nullable().optional(),
  })
  .strict();
const ServiceAccountApiKeyPageSchema = ServiceAccountPageSchema.extend({ items: z.array(AdminApiKeySchema) });
const NewServiceAccountApiKeySchema = z.object({
  credential: AdminApiKeySchema.omit({ serviceAccount: true, owner: true }),
  token: z.string(),
});

type IdentityAdminDependencies = {
  apps: () => Promise<Array<{ id: string; name: string }>>;
  status: typeof getIdentitySigningKeyStatus;
  rewrap: typeof rewrapIdentitySigningKeys;
  revoke: typeof revokeIdentitySigningKey;
  serviceAccounts: Pick<
    typeof serviceAccounts,
    "getByResource" | "getOrCreateResourceBound" | "createStandalone" | "listStandalone" | "get" | "getForAdmin" | "setStatus"
  >;
  credentials: Pick<
    typeof serviceAccountCredentials,
    "createResourceApiToken" | "createStandaloneApiToken" | "getOverview" | "listOverview" | "revoke"
  >;
  mandates: Pick<typeof mandates, "list">;
  audit: Pick<typeof audit, "record">;
  avatars: {
    state: typeof getServiceAccountAvatarState;
    update: typeof updateServiceAccountAvatar;
    clear: typeof clearServiceAccountAvatar;
  };
};

const dependencies: IdentityAdminDependencies = {
  apps: async () => (await listApps()).map(({ id, name }) => ({ id, name })),
  status: getIdentitySigningKeyStatus,
  rewrap: rewrapIdentitySigningKeys,
  revoke: revokeIdentitySigningKey,
  serviceAccounts,
  credentials: serviceAccountCredentials,
  mandates,
  audit,
  avatars: { state: getServiceAccountAvatarState, update: updateServiceAccountAvatar, clear: clearServiceAccountAvatar },
};

const auditActor = (user: AuthContext["Variables"]["user"]) => ({
  userId: user.id,
  uid: user.uid,
  provider: user.provider,
  roles: user.roles,
});

export const createAdminIdentityRoutes = (
  authenticate: MiddlewareHandler<AuthContext> = auth.requireRole("admin"),
  service: IdentityAdminDependencies = dependencies,
) =>
  new Hono<AuthContext>()
    // Mandate lists hold every user's grant inputs, which users write at will and which can carry private text.
    .use("*", noTransform())
    .use(authenticate)
    .use("*", (c, next) =>
      ["POST", "PUT", "PATCH", "DELETE"].includes(c.req.method) ? auth.requireOAuthScope("write", "admin")(c, next) : next(),
    )
    .use("*", async (c, next) => {
      c.header("Cache-Control", "no-store");
      await next();
    })
    .get(
      "/workloads",
      describeRoute({ tags: ["App credentials"], summary: "List registered applications for workload credentials" }),
      async (c) => c.json(await service.apps()),
    )
    .get(
      "/workloads/credentials",
      describeRoute({ tags: ["App credentials"], summary: "List credential metadata across applications without secrets" }),
      v("query", WorkloadCredentialListQuerySchema),
      async (c) =>
        c.json(
          await service.credentials.listOverview({
            pagination: c.req.valid("query"),
            filter: { serviceAccountKind: "resource_bound", resourceType: "cloud.app" },
          }),
        ),
    )
    .patch(
      "/workloads/:appId",
      describeRoute({ tags: ["App credentials"], summary: "Enable or disable app workload issuance and calls across all instances" }),
      v("param", WorkloadAppParamsSchema),
      v("json", ServiceAccountStatusInputSchema),
      async (c) =>
        respond(c, async () => {
          const { appId } = c.req.valid("param");
          const { status } = c.req.valid("json");
          const account = await service.serviceAccounts.getByResource({ appId, resourceType: "cloud.app", resourceId: appId });
          if (!account) return fail(err.notFound("Workload service account"));
          const updated = await service.serviceAccounts.setStatus({ id: account.id, status });
          if (!updated.ok) return updated;
          await service.audit.record({
            action: status === "disabled" ? "service_account.disable" : "service_account.enable",
            outcome: "allowed",
            actor: auditActor(c.get("user")),
            target: { type: "service_account", id: account.id, label: account.name },
            metadata: { appId, serviceAccountId: account.id, status },
          });
          return ok({ appId, status });
        }),
    )
    .post(
      "/workloads/:appId/credentials",
      describeRoute({ tags: ["App credentials"], summary: "Create an app-bound credential; return its token once" }),
      v("param", WorkloadAppParamsSchema),
      v("json", WorkloadCredentialInputSchema),
      async (c) =>
        respond(
          c,
          async () => {
            const { appId } = c.req.valid("param");
            const input = c.req.valid("json");
            const actor = c.get("user");
            const account = await service.serviceAccounts.getOrCreateResourceBound({
              name: `${appId} workload`,
              appId,
              resourceType: "cloud.app",
              resourceId: appId,
              createdBy: actor.id,
            });
            if (!account.ok) return fail(account.error);

            // The raw token intentionally appears only in this one create response.
            return service.credentials.createResourceApiToken({
              serviceAccountId: account.data.id,
              actor,
              name: input.name,
              scopes: input.scopes,
              expiresAt: input.expiresAt,
            });
          },
          201,
        ),
    )
    .get(
      "/workloads/:appId/credentials",
      describeRoute({ tags: ["App credentials"], summary: "List app credential metadata without secrets" }),
      v("param", WorkloadAppParamsSchema),
      v("query", WorkloadCredentialListQuerySchema),
      async (c) => {
        const { appId } = c.req.valid("param");
        return c.json(
          await service.credentials.listOverview({
            pagination: c.req.valid("query"),
            filter: { serviceAccountKind: "resource_bound", appId, resourceType: "cloud.app", resourceId: appId },
          }),
        );
      },
    )
    .delete(
      "/workloads/:appId/credentials/:credentialId",
      describeRoute({ tags: ["App credentials"], summary: "Revoke one exact app credential" }),
      v("param", WorkloadCredentialParamsSchema),
      async (c) =>
        respond(c, async () => {
          const { appId, credentialId } = c.req.valid("param");
          const credential = await service.credentials.getOverview({ id: credentialId });
          if (
            !credential ||
            credential.serviceAccount.appId !== appId ||
            credential.serviceAccount.resourceType !== "cloud.app" ||
            credential.serviceAccount.resourceId !== appId
          ) {
            return fail(err.notFound("Workload credential"));
          }

          const revoked = await service.credentials.revoke({ credentialId, actor: c.get("user") });
          return revoked.ok ? ok({ revoked: true as const }) : revoked;
        }),
    )
    // Accounts of the organization are created and listed here. Access is granted to them like to a person; a new one starts
    // with nothing. It signs in with an OAuth client (OAuth admin API) or an API key. An account of a person or an object is
    // read and blocked here by its id; its owner creates it.
    .get(
      "/service-accounts",
      describeRoute({
        tags: ["Service accounts"],
        summary: "List the service accounts of the organization",
        responses: { 200: jsonResponse(ServiceAccountPageSchema, "One page of the accounts") },
      }),
      v("query", ServiceAccountListQuerySchema),
      async (c) => c.json(await service.serviceAccounts.listStandalone(c.req.valid("query"))),
    )
    .post(
      "/service-accounts",
      describeRoute({
        tags: ["Service accounts"],
        summary: "Create a service account of the organization without any access",
        responses: { 201: jsonResponse(AdminServiceAccountSchema, "The new account") },
      }),
      v("json", ServiceAccountInputSchema),
      async (c) =>
        respond(
          c,
          async () => {
            const input = c.req.valid("json");
            const actor = c.get("user");
            const created = await service.serviceAccounts.createStandalone({ name: input.name, createdBy: actor.id });
            if (!created.ok) return created;
            await service.audit.record({
              action: "service_account.create",
              outcome: "allowed",
              actor: auditActor(actor),
              target: { type: "service_account", id: created.data.id, label: created.data.name },
              metadata: { serviceAccountId: created.data.id },
            });
            const shown = await service.serviceAccounts.getForAdmin({ id: created.data.id });
            return shown ? ok(shown) : fail(err.notFound("Service account"));
          },
          201,
        ),
    )
    .get(
      "/service-accounts/:id",
      describeRoute({
        tags: ["Service accounts"],
        summary: "Read any service account with its owner",
        responses: { 200: jsonResponse(AdminServiceAccountSchema, "The account") },
      }),
      v("param", ServiceAccountParamsSchema),
      async (c) =>
        respond(c, async () => {
          const account = await service.serviceAccounts.getForAdmin(c.req.valid("param"));
          return account ? ok(account) : fail(err.notFound("Service account"));
        }),
    )
    .patch(
      "/service-accounts/:id",
      describeRoute({
        tags: ["Service accounts"],
        summary: "Enable or disable a service account; disabled accounts reject every credential immediately",
        description:
          "Every account of a person, an object or the organization. An account that waits for its app cannot be made active (409); one that was disabled before waits again. The own account of an app and an account of Code are refused (409): stop the app or the Code instead. An account whose object no longer exists cannot be enabled (409), and neither can the account of a personal agent that was deleted (409). If an app takes the account over at the same moment, nothing changes (409).",
        responses: { 200: jsonResponse(AdminServiceAccountSchema, "The account with its new status") },
      }),
      v("param", ServiceAccountParamsSchema),
      v("json", ServiceAccountStatusInputSchema),
      async (c) =>
        respond(c, async () => {
          const { id } = c.req.valid("param");
          const { status } = c.req.valid("json");
          const actor = c.get("user");
          const account = await service.serviceAccounts.get({ id });
          if (!account) return fail(err.notFound("Service account"));
          const elsewhere = administeredElsewhere(account);
          if (elsewhere) return fail(elsewhere);
          const updated = await service.serviceAccounts.setStatus({ id, status });
          if (!updated.ok) return updated;
          await service.audit.record({
            action: status === "disabled" ? "service_account.disable" : "service_account.enable",
            outcome: "allowed",
            actor: auditActor(actor),
            target: { type: "service_account", id: account.id, label: account.name },
            metadata: { serviceAccountId: account.id, status: updated.data },
          });
          const shown = await service.serviceAccounts.getForAdmin({ id });
          return shown ? ok(shown) : fail(err.notFound("Service account"));
        }),
    )
    // Every service account shows a robot drawn from its id until someone customises it or sets a photo.
    .get(
      "/service-accounts/:id/avatar",
      describeRoute({
        tags: ["Service accounts"],
        summary: "Read the picture of a service account of the organization: its robot or photo",
      }),
      v("param", ServiceAccountParamsSchema),
      async (c) =>
        respond(c, async () => {
          const { id } = c.req.valid("param");
          const account = await service.serviceAccounts.get({ id });
          if (!account || !isOrganizationAccount(account)) return fail(err.notFound("Service account"));
          const state = await service.avatars.state({ id });
          return state ? ok(state) : fail(err.notFound("Service account"));
        }),
    )
    .put(
      "/service-accounts/:id/avatar",
      describeRoute({
        tags: ["Service accounts"],
        summary: "Set the picture of a service account of the organization: a photo, a customised robot, or which of them shows",
      }),
      v("param", ServiceAccountParamsSchema),
      v("json", SaveServiceAccountAvatarSchema),
      async (c) =>
        respond(c, async () => {
          const { id } = c.req.valid("param");
          const actor = c.get("user");
          const account = await service.serviceAccounts.get({ id });
          if (!account || !isOrganizationAccount(account)) return fail(err.notFound("Service account"));
          const updated = await service.avatars.update({ id, change: c.req.valid("json") });
          if (!updated.ok) return fail(updated.status === 409 ? err.conflict(updated.error) : err.badInput(updated.error));
          await service.audit.record({
            action: "service_account.avatar.update",
            outcome: "allowed",
            actor: auditActor(actor),
            target: { type: "service_account", id: account.id, label: account.name },
            metadata: { serviceAccountId: account.id, kind: updated.data.kind },
          });
          return ok(updated.data);
        }),
    )
    .delete(
      "/service-accounts/:id/avatar",
      describeRoute({
        tags: ["Service accounts"],
        summary: "Delete the photo of a service account of the organization; its robot shows again",
      }),
      v("param", ServiceAccountParamsSchema),
      async (c) =>
        respond(c, async () => {
          const { id } = c.req.valid("param");
          const actor = c.get("user");
          const account = await service.serviceAccounts.get({ id });
          if (!account || !isOrganizationAccount(account)) return fail(err.notFound("Service account"));
          const cleared = await service.avatars.clear({ id });
          if (!cleared.ok) return fail(err.notFound("Service account"));
          await service.audit.record({
            action: "service_account.avatar.clear",
            outcome: "allowed",
            actor: auditActor(actor),
            target: { type: "service_account", id: account.id, label: account.name },
            metadata: { serviceAccountId: account.id },
          });
          return ok(cleared.data);
        }),
    )
    .post(
      "/service-accounts/:id/api-keys",
      describeRoute({
        tags: ["Service accounts"],
        summary: "Create an API key for a service account of the organization; return its token once",
        responses: { 201: jsonResponse(NewServiceAccountApiKeySchema, "The key and its token") },
      }),
      v("param", ServiceAccountParamsSchema),
      v("json", ServiceAccountApiKeyInputSchema),
      async (c) =>
        respond(
          c,
          // The raw token intentionally appears only in this one create response.
          async () => {
            const created = await service.credentials.createStandaloneApiToken({
              serviceAccountId: c.req.valid("param").id,
              actor: c.get("user"),
              ...c.req.valid("json"),
            });
            if (!created.ok) return created;
            const { scopes: _, ...credential } = created.data.credential;
            return ok({ credential, token: created.data.token });
          },
          201,
        ),
    )
    .get(
      "/service-accounts/:id/api-keys",
      describeRoute({
        tags: ["Service accounts"],
        summary: "List the API keys of any service account with its owner, without secrets",
        responses: { 200: jsonResponse(ServiceAccountApiKeyPageSchema, "One page of the keys") },
      }),
      v("param", ServiceAccountParamsSchema),
      v("query", WorkloadCredentialListQuerySchema),
      async (c) =>
        respond(c, async () => {
          const account = await service.serviceAccounts.get(c.req.valid("param"));
          if (!account) return fail(err.notFound("Service account"));
          const page = await service.credentials.listOverview({
            pagination: c.req.valid("query"),
            filter: { serviceAccountId: account.id, ownAccountsOfPeople: "include" },
          });
          return ok({ ...page, items: page.items.map(adminApiKey) });
        }),
    )
    .delete(
      "/service-accounts/:id/api-keys/:credentialId",
      describeRoute({ tags: ["Service accounts"], summary: "Revoke one API key of exactly this service account" }),
      v("param", ServiceAccountParamsSchema.extend({ credentialId: z.uuid() }).strict()),
      async (c) =>
        respond(c, async () => {
          const { id, credentialId } = c.req.valid("param");
          const credential = await service.credentials.getOverview({ id: credentialId });
          if (!credential || credential.serviceAccountId !== id) return fail(err.notFound("API key"));
          const revoked = await service.credentials.revoke({ credentialId, actor: c.get("user") });
          return revoked.ok ? ok({ revoked: true as const }) : revoked;
        }),
    )
    .get("/mandates", v("query", MandateListQuerySchema), async (c) => {
      const query = c.req.valid("query");
      return c.json(
        await service.mandates.list({
          scope: { kind: "admin" },
          pagination: { page: query.page, perPage: query.perPage },
          filter: { ownerAppId: query.ownerAppId, state: query.state },
        }),
      );
    })
    .get("/keys", async (c) =>
      c.json({ keys: await service.status(), metrics: identityMetrics.snapshot(), mandateMetrics: mandateMetrics.snapshot() }),
    )
    .post("/keys/rewrap", async (c) => c.json({ rewrapped: await service.rewrap() }))
    .post(
      "/keys/:kid/revoke",
      v("param", z.object({ kid: z.uuid() })),
      v("json", z.object({ reason: z.string().trim().min(1).max(500) })),
      async (c) => {
        const revoked = await service.revoke({
          kid: c.req.valid("param").kid,
          reason: c.req.valid("json").reason,
        });
        return revoked ? c.json({ revoked: true }) : c.json({ message: "Signing key not found" }, 404);
      },
    );

export default createAdminIdentityRoutes();
