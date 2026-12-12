import { sql } from "@k2b/cloud";
import type { CapabilityExecutionContext } from "@k2b/cloud/contracts";
import {
  type AuthContext,
  auth,
  createPermissionContext,
  defineFactLoader,
  defineRule,
  getEffectivePermissions,
  type PermissionContext,
  type PermissionLevel,
  type RequestAuthority,
} from "@k2b/cloud/server";
import type { Context, MiddlewareHandler } from "hono";
import { fixedBookPermission } from "./service/access";
import { isUuid } from "./service/shared";

const facts = defineFactLoader({
  name: "contacts.book.facts",
  canonicalize: (id) => (isUuid(id) ? id.toLowerCase() : null),
  load: async (scope, ids, db) => {
    const open = ids.filter((id) => fixedBookPermission(scope.actor, id) !== "none");
    const values = await getEffectivePermissions(
      {
        resources: open.flatMap((id) =>
          [false, true].map((members) => ({
            subject: scope.accessSubject,
            accessIds: sql`SELECT ba.access_id FROM contacts.book_access ba JOIN auth.access a ON a.id = ba.access_id
        WHERE ba.book_id = ${id}::uuid AND (${!members} OR a.user_id IS NOT NULL OR a.group_id IS NOT NULL OR a.service_account_id IS NOT NULL OR a.authenticated_only)`,
          })),
        ),
      },
      db,
    );
    return new Map(
      ids.map((id) => {
        const index = open.indexOf(id);
        return [
          id,
          {
            book: index < 0 ? ("none" as const) : (values[index * 2] ?? "none"),
            member: index < 0 ? ("none" as const) : (values[index * 2 + 1] ?? "none"),
          },
        ];
      }),
    );
  },
});

export const contactBook = defineRule({ name: "contacts.book", loader: facts, decide: (facts) => facts.book });
export const bookMembership = defineRule({ name: "contacts.book.membership", loader: facts, decide: (facts) => facts.member });

export const createContactPermissions = (authority: RequestAuthority, signal?: AbortSignal) => ({
  ...createPermissionContext(authority, { signal }),
  canManageBook: async (id: string, db: typeof sql) =>
    (await createPermissionContext(authority, { db, signal }).require(contactBook, id, "admin")).ok,
});
export type ContactPermissions = ReturnType<typeof createContactPermissions>;

declare module "hono" {
  interface ContextVariableMap {
    contactsPermissions: ContactPermissions;
  }
}

/** Installed inside each application router, after that router's authentication. */
export const contactPermissionMiddleware: MiddlewareHandler<AuthContext> = auth.readOnlyMiddleware(async (c, next) => {
  c.set("contactsPermissions", createContactPermissions(auth.getAuthority(c), c.req.raw.signal));
  await next();
});

export function contactPermissions(c: Pick<Context<AuthContext>, "get">): ContactPermissions {
  const permissions = c.get("contactsPermissions");
  if (!permissions) throw new Error("Contacts permission context is missing");
  return permissions;
}

/** Capabilities and event projections enter independently of the HTTP application router. */
export function capabilityPermissions(context: Pick<CapabilityExecutionContext, "authority" | "signal">): PermissionContext {
  if (!context.authority) throw new Error("Contacts capability authority is missing");
  return createPermissionContext(context.authority, { signal: context.signal });
}

export type BookMinimum = Exclude<PermissionLevel, "none">;
