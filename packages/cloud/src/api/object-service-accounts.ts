import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { type DescribeRouteOptions, describeRoute } from "hono-openapi";
import { z } from "zod";
import { appRoutePrefix } from "../_internal/app-access-path";
import type { AppMeta } from "../contracts/app";
import { type CapabilityDefinitions, CLOUD_RESOURCE_ID_MAX_LENGTH } from "../contracts/capabilities";
import {
  OBJECT_SERVICE_ACCOUNT_LEVELS,
  type ObjectServiceAccountLevel,
  type ObjectServiceAccountsDeclaration,
} from "../contracts/object-service-accounts";
import { AvatarStateSchema, MAX_AVATAR_DATA_URL_LENGTH, SaveServiceAccountAvatarSchema } from "../contracts/profile";
import {
  createPagination,
  ErrorResponseSchema,
  NewServiceAccountKeySchema,
  PaginationQuerySchema,
  PaginationResponseSchema,
  parsePagination,
  ServiceAccountKeySchema,
} from "../contracts/shared";
import { type AuthContext, auth, getLocale, jsonResponse, rateLimit, requiresAuth, respond, v } from "../server";
import { oauthScopeByOperation } from "../server/middleware/auth";
import {
  type ObjectServiceAccountCaller,
  type ObjectServiceAccountType,
  objectServiceAccountType,
} from "../services/object-service-account-grants";
import { objectServiceAccounts } from "../services/object-service-accounts";
import { createObjectServiceAccountAccessRoutes } from "./object-service-account-access";

/** Below the first routed prefix of the application, beside the other routes that Cloud adds to it. */
export const objectServiceAccountsPath = (app: Pick<AppMeta, "id" | "routes">): string => `${appRoutePrefix(app)}/_cloud/service-accounts`;

const BODY_MAX_BYTES = 4096;
const PICTURE_MAX_BYTES = MAX_AVATAR_DATA_URL_LENGTH + BODY_MAX_BYTES;

const RefSchema = z.object({ type: z.string(), id: z.string() });
export const ObjectServiceAccountSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  avatarHash: z.string().nullable(),
  level: z.enum(OBJECT_SERVICE_ACCOUNT_LEVELS).nullable().describe("The level at this object. Null while the account has no access here."),
  status: z.enum(["active", "disabled", "waiting"]),
  key: ServiceAccountKeySchema.nullable().describe("The API key, never its secret. Null means that nobody can sign in with this account."),
  managedBy: z
    .object({
      appId: z.string(),
      for: RefSchema.nullable(),
      lastRunAt: z
        .string()
        .nullable()
        .describe("When the Code behind this account last ran. Null for every other account, and while Cloud has no run on record."),
    })
    .nullable()
    .describe("Null for an account created by hand. Cloud or the application looks after the others, so they are read-only here."),
  createdAt: z.string(),
});
const ListSchema = z.object({ items: z.array(ObjectServiceAccountSchema), pagination: PaginationResponseSchema });
const ChangedKeySchema = z.object({ account: ObjectServiceAccountSchema, key: NewServiceAccountKeySchema });
const CreatedSchema = z.object({ account: ObjectServiceAccountSchema, key: NewServiceAccountKeySchema.nullable() });

const ObjectParams = z.object({ objectId: z.string().min(1).max(CLOUD_RESOURCE_ID_MAX_LENGTH) });
const AccountParams = ObjectParams.extend({ accountId: z.uuid().toLowerCase() });
const KeyParams = AccountParams.extend({ keyId: z.uuid().toLowerCase() });
const NameSchema = z.string().trim().min(1).max(120);
const ExpirySchema = z.iso.datetime().nullable();
const KeyInput = z.object({ expiresAt: ExpirySchema.default(null) }).strict();
const ReplaceInput = z
  .object({ expiresAt: ExpirySchema.optional().describe("Without it the new key ends when the old one would have.") })
  .strict();

const errors = {
  401: jsonResponse(ErrorResponseSchema, "Nobody is signed in"),
  403: jsonResponse(
    ErrorResponseSchema,
    "The caller is not a person who manages the object, or this sign-in may not do it. `ADMIN_SCOPE_REQUIRED`: the sign-in lacks the scope `admin`",
  ),
  404: jsonResponse(ErrorResponseSchema, "The object, the account or the key does not exist, or the caller may not see the object"),
  409: jsonResponse(ErrorResponseSchema, "Something changed at the same time. Try again"),
};
const writeErrors = {
  ...errors,
  400: jsonResponse(ErrorResponseSchema, "Invalid input"),
  409: jsonResponse(ErrorResponseSchema, "Something changed at the same time, or the account already has a key"),
};

/** The type stands in this closure. A request names only the object, the account and the key. */
const createTypeRoutes = (type: ObjectServiceAccountType) => {
  const LevelSchema = z.enum(type.levels as [ObjectServiceAccountLevel, ...ObjectServiceAccountLevel[]]);
  const CreateInput = z
    .object({
      name: NameSchema,
      level: LevelSchema,
      key: KeyInput.nullable().default(null),
      picture: SaveServiceAccountAvatarSchema.optional().describe("Without it the account gets a robot of its own."),
    })
    .strict();
  const UpdateInput = z
    .object({ name: NameSchema.optional(), level: LevelSchema.optional() })
    .strict()
    .refine((input) => input.name !== undefined || input.level !== undefined, "Name what to change");
  const describe = (summary: string, description: string, responses: DescribeRouteOptions["responses"]) =>
    describeRoute({ tags: ["Service accounts"], summary: `${summary} (${type.localType})`, description, ...requiresAuth, responses });
  const caller = (c: Parameters<typeof auth.getAuthority>[0]): ObjectServiceAccountCaller => ({
    authority: auth.getAuthority(c),
    locale: getLocale(c),
    requestId: c.req.header("x-request-id"),
  });

  // Every change says `oauthScopeByOperation`, because the service checks the scope: a sign-in that is too weak gets the same
  // answer for reading and for changing. A route without it needs the scope `write` at least, as everywhere.
  return new Hono<AuthContext>()
    .use("*", async (c, next) => {
      c.header("Cache-Control", "private, no-store");
      await next();
    })
    .use(rateLimit())
    .use("*", auth.requireRole("authenticated"))
    .get(
      "/:objectId",
      describe("List service accounts", "Every account that belongs to the object, oldest first. Never a key itself.", {
        ...errors,
        200: jsonResponse(ListSchema, "Service accounts of the object"),
      }),
      v("param", ObjectParams),
      v("query", PaginationQuerySchema),
      async (c) => {
        const page = parsePagination(c.req.valid("query"));
        const listed = await objectServiceAccounts.list(type, c.req.valid("param").objectId, caller(c), page);
        return respond(
          c,
          listed.ok ? { ok: true, data: { items: listed.data.items, pagination: createPagination(page, listed.data.total) } } : listed,
        );
      },
    )
    .post(
      "/:objectId",
      oauthScopeByOperation,
      // An API key outlives the phone: the mobile app cannot create one.
      auth.rejectAppSession,
      describe("Create a service account", "Creates the account with its level and, if `key` is set, with an API key.", {
        ...writeErrors,
        201: jsonResponse(CreatedSchema, "Service account created"),
      }),
      bodyLimit({ maxSize: PICTURE_MAX_BYTES }),
      v("param", ObjectParams),
      v("json", CreateInput),
      async (c) => respond(c, objectServiceAccounts.create(type, c.req.valid("param").objectId, caller(c), c.req.valid("json")), 201),
    )
    .patch(
      "/:objectId/:accountId",
      oauthScopeByOperation,
      describe("Change a service account", "Changes the name, the level at this object, or both.", {
        ...writeErrors,
        200: jsonResponse(ObjectServiceAccountSchema, "Service account changed"),
      }),
      bodyLimit({ maxSize: BODY_MAX_BYTES }),
      v("param", AccountParams),
      v("json", UpdateInput),
      async (c) => {
        const { objectId, accountId } = c.req.valid("param");
        return respond(c, objectServiceAccounts.update(type, objectId, accountId, caller(c), c.req.valid("json")));
      },
    )
    .delete(
      "/:objectId/:accountId",
      oauthScopeByOperation,
      auth.rejectAppSession,
      describe("Delete a service account", "Deletes the account with its key and all its access.", {
        ...writeErrors,
        200: jsonResponse(z.object({ deleted: z.literal(true) }), "Service account deleted"),
      }),
      v("param", AccountParams),
      async (c) => {
        const { objectId, accountId } = c.req.valid("param");
        const removed = await objectServiceAccounts.remove(type, objectId, accountId, caller(c));
        return respond(c, removed.ok ? { ok: true, data: { deleted: true as const } } : removed);
      },
    )
    .get(
      "/:objectId/:accountId/avatar",
      describe("Read the picture of a service account", "Its robot or its photo.", {
        ...errors,
        200: jsonResponse(AvatarStateSchema, "Picture"),
      }),
      v("param", AccountParams),
      async (c) => {
        const { objectId, accountId } = c.req.valid("param");
        return respond(c, objectServiceAccounts.pictureOf(type, objectId, accountId, caller(c)));
      },
    )
    .put(
      "/:objectId/:accountId/avatar",
      oauthScopeByOperation,
      describe("Change the picture of a service account", "A photo, a customised robot, or which of them shows.", {
        ...writeErrors,
        200: jsonResponse(AvatarStateSchema, "Picture changed"),
      }),
      bodyLimit({ maxSize: PICTURE_MAX_BYTES }),
      v("param", AccountParams),
      v("json", SaveServiceAccountAvatarSchema),
      async (c) => {
        const { objectId, accountId } = c.req.valid("param");
        return respond(c, objectServiceAccounts.changePicture(type, objectId, accountId, caller(c), c.req.valid("json")));
      },
    )
    .delete(
      "/:objectId/:accountId/avatar",
      oauthScopeByOperation,
      describe("Delete the photo of a service account", "Its robot shows again.", {
        ...writeErrors,
        200: jsonResponse(AvatarStateSchema, "Photo deleted"),
      }),
      v("param", AccountParams),
      async (c) => {
        const { objectId, accountId } = c.req.valid("param");
        return respond(c, objectServiceAccounts.changePicture(type, objectId, accountId, caller(c), "clear"));
      },
    )
    .post(
      "/:objectId/:accountId/key",
      oauthScopeByOperation,
      auth.rejectAppSession,
      describe("Create the API key of a service account", "Each account has at most one key.", {
        ...writeErrors,
        201: jsonResponse(ChangedKeySchema, "API key created"),
      }),
      bodyLimit({ maxSize: BODY_MAX_BYTES }),
      v("param", AccountParams),
      v("json", KeyInput),
      async (c) => {
        const { objectId, accountId } = c.req.valid("param");
        return respond(c, objectServiceAccounts.addKey(type, objectId, accountId, caller(c), c.req.valid("json")), 201);
      },
    )
    .post(
      "/:objectId/:accountId/key/:keyId/replace",
      oauthScopeByOperation,
      auth.rejectAppSession,
      describe(
        "Replace the API key of a service account",
        "The old key ends at once. Of two replacements at the same time one is refused.",
        {
          ...writeErrors,
          201: jsonResponse(ChangedKeySchema, "API key replaced"),
        },
      ),
      bodyLimit({ maxSize: BODY_MAX_BYTES }),
      v("param", KeyParams),
      v("json", ReplaceInput),
      async (c) => {
        const { objectId, accountId, keyId } = c.req.valid("param");
        const { expiresAt } = c.req.valid("json");
        const input = { expiresAt: expiresAt ?? null, keepExpiry: expiresAt === undefined, replaces: keyId };
        return respond(c, objectServiceAccounts.addKey(type, objectId, accountId, caller(c), input), 201);
      },
    )
    .delete(
      "/:objectId/:accountId/key/:keyId",
      oauthScopeByOperation,
      auth.rejectAppSession,
      describe("Delete the API key of a service account", "The account and its access stay. It only cannot sign in.", {
        ...writeErrors,
        200: jsonResponse(ObjectServiceAccountSchema, "API key deleted"),
      }),
      v("param", KeyParams),
      async (c) => {
        const { objectId, accountId, keyId } = c.req.valid("param");
        return respond(c, objectServiceAccounts.removeKey(type, objectId, accountId, keyId, caller(c)));
      },
    );
};

/** For the typed client of one type: every type has the same routes. */
export type ObjectServiceAccountRoutes = ReturnType<typeof createTypeRoutes>;

const declaredTypes = (definitions: CapabilityDefinitions | undefined): [string, ObjectServiceAccountsDeclaration][] =>
  Object.entries(definitions?.types ?? {}).flatMap(([localType, { serviceAccounts }]) =>
    serviceAccounts ? [[localType, serviceAccounts] as [string, ObjectServiceAccountsDeclaration]] : [],
  );

/** One set of routes for each type that declares service accounts, or null for an application that declares none. */
export const createObjectServiceAccountRoutes = (appId: string, definitions: CapabilityDefinitions | undefined) => {
  const types = declaredTypes(definitions);
  if (types.length === 0) return null;
  const router = new Hono<AuthContext>();
  for (const [localType, declaration] of types) {
    const type = objectServiceAccountType(appId, localType, declaration);
    const routes = createTypeRoutes(type);
    // Where belonging to the object is the whole right, there is no access to give to an account from elsewhere.
    if (type.keepsGrants) routes.route("/", createObjectServiceAccountAccessRoutes(type));
    router.route(`/${localType}`, routes);
  }
  return router;
};
