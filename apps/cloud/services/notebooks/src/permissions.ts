import { sql } from "@k2b/cloud";
import type { CapabilityExecutionContext, User } from "@k2b/cloud/contracts";
import { hasRole } from "@k2b/cloud/contracts";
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
  requestCaller,
} from "@k2b/cloud/server";
import type { Context, MiddlewareHandler } from "hono";
import { z } from "zod";

const canonicalize = (id: string) => (z.uuid().safeParse(id).success ? id.toLowerCase() : null);
const facts = defineFactLoader({
  name: "notebooks.notebook.facts",
  canonicalize,
  load: async (scope, ids, db) => {
    const values = await getEffectivePermissions(
      {
        resources: ids.flatMap((id) =>
          [false, true].map((members) => ({
            subject: scope.accessSubject,
            accessIds: sql`SELECT na.access_id FROM notebooks.notebook_access na JOIN auth.access a ON a.id=na.access_id
 WHERE na.notebook_id = ${id}::uuid AND (${!members} OR a.user_id IS NOT NULL OR a.group_id IS NOT NULL OR a.service_account_id IS NOT NULL OR a.authenticated_only)`,
          })),
        ),
      },
      db,
    );
    return new Map(ids.map((id, index) => [id, { grant: values[index * 2] ?? "none", member: values[index * 2 + 1] ?? "none" }]));
  },
});
export const notebookGrant = defineRule({ name: "notebooks.notebook", loader: facts, decide: (f) => f.grant });
export const notebookMember = defineRule({ name: "notebooks.notebook.member", loader: facts, decide: (f) => f.member });

// Only interactive workspace routes allow the installation administrator override.
// History, annotations, capabilities and live checks always use the viewer's grants.
const administrator = defineRule({
  name: "notebooks.notebook.administrator",
  loader: defineFactLoader({
    name: "notebooks.administrator",
    canonicalize,
    load: async (scope, ids) => {
      const user = scope.actor.kind === "user" ? scope.actor.user : scope.actor.delegatedUser;
      return new Map(ids.map((id) => [id, !!user && hasRole(user, "admin")]));
    },
  }),
  decide: (admin) => (admin ? "admin" : "none"),
});
export type NotebookPermissions = {
  context: PermissionContext;
  rule: typeof notebookGrant | typeof administrator;
  forExecutor: (db: typeof sql) => PermissionContext;
};
export type NotebookMinimum = Exclude<PermissionLevel, "none">;
export const notebookPermissions = (
  authority: RequestAuthority,
  signal?: AbortSignal,
  rule: NotebookPermissions["rule"] = notebookGrant,
): NotebookPermissions => ({
  context: createPermissionContext(authority, { app: "notebooks", signal }),
  rule,
  forExecutor: (db) => createPermissionContext(authority, { app: "notebooks", db, signal }),
});
export const workspaceAuthority = (authority: RequestAuthority, signal?: AbortSignal) => {
  const user = requestCaller(authority).person;
  return notebookPermissions(authority, signal, user && hasRole(user, "admin") ? administrator : notebookGrant);
};
export const workspacePermissions = <E extends AuthContext>(c: Context<E>): NotebookPermissions =>
  workspaceAuthority(auth.getAuthority(c), c.req.raw.signal);
export const sessionPermissions = (user: User): NotebookPermissions =>
  notebookPermissions({
    actor: { kind: "user", user },
    accessSubject: { type: "user", userId: user.id },
    credentialKind: "session",
    scopes: [],
  });
export const capabilityPermissions = (entry: Pick<CapabilityExecutionContext, "authority" | "signal">): NotebookPermissions => {
  if (!entry.authority) throw new Error("Notebook capability authority is missing");
  return notebookPermissions(entry.authority, entry.signal);
};
/** The access that counts belongs to whoever signed in: the person, also through a program with all their rights, or the account itself. */
export const actsForSubject = ({ actor, accessSubject: subject }: Pick<RequestAuthority, "actor" | "accessSubject">): boolean => {
  const person = actor.kind === "user" ? actor.user : actor.delegatedUser;
  return subject.type === "user"
    ? subject.userId === person?.id
    : actor.kind === "service_account" && !person && subject.serviceAccountId === actor.serviceAccount.id;
};
declare module "hono" {
  interface ContextVariableMap {
    notebookPermissions: NotebookPermissions;
  }
}
export const notebookPermissionMiddleware: MiddlewareHandler<AuthContext> = auth.readOnlyMiddleware(async (c, next) => {
  c.set("notebookPermissions", workspacePermissions(c));
  await next();
});
