import { sql } from "@k2b/cloud";
import type { CapabilityExecutionContext, User } from "@k2b/cloud/contracts";
import { hasRole } from "@k2b/cloud/contracts";
import {
  type AuthContext,
  auth,
  authorizedId,
  createPermissionContext,
  defineFactLoader,
  defineRule,
  getEffectivePermissions,
  type PermissionContext,
  type PermissionLevel,
  type RequestAuthority,
} from "@k2b/cloud/server";
import type { Context, MiddlewareHandler } from "hono";
import { z } from "zod";

const canonicalize = (id: string) => (z.uuid().safeParse(id).success ? id.toLowerCase() : null);
const facts = defineFactLoader({
  name: "notebooks.notebook.facts",
  canonicalize,
  load: async (scope, ids, db) => {
    const account = scope.actor.kind === "service_account" ? scope.actor.serviceAccount : null;
    const open = ids.filter(
      (id) =>
        account?.kind !== "resource_bound" ||
        (account.appId === "notebooks" && account.resourceType === "notebook" && account.resourceId === id),
    );
    const values = await getEffectivePermissions(
      {
        resources: open.flatMap((id) =>
          [false, true].map((members) => ({
            subject: scope.accessSubject,
            accessIds: sql`SELECT na.access_id FROM notebooks.notebook_access na JOIN auth.access a ON a.id=na.access_id
 WHERE na.notebook_id = ${id}::uuid AND (${!members} OR a.user_id IS NOT NULL OR a.group_id IS NOT NULL OR a.service_account_id IS NOT NULL OR a.authenticated_only)`,
          })),
        ),
      },
      db,
    );
    return new Map(open.map((id, index) => [id, { grant: values[index * 2] ?? "none", member: values[index * 2 + 1] ?? "none" }]));
  },
});
export const notebookGrant = defineRule({ name: "notebooks.notebook", loader: facts, decide: (f) => f.grant });
// Rendering an unsaved draft is a read operation reserved for notebook writers.
const draftPreview = defineRule({
  name: "notebooks.notebook.draftPreview",
  loader: facts,
  decide: ({ grant }) => (grant === "write" || grant === "admin" ? "read" : "none"),
});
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
export async function authorizeBookPreview({ context, rule }: NotebookPermissions, id: string, markdown: string | undefined) {
  const preview = markdown !== undefined && rule === notebookGrant ? draftPreview : rule;
  const proof = await context.require(preview, id, "read");
  return proof.ok ? authorizedId(proof.data, preview, "read") : null;
}
export type NotebookMinimum = Exclude<PermissionLevel, "none">;
export const notebookPermissions = (
  authority: RequestAuthority,
  signal?: AbortSignal,
  rule: NotebookPermissions["rule"] = notebookGrant,
): NotebookPermissions => ({
  context: createPermissionContext(authority, { signal }),
  rule,
  forExecutor: (db) => createPermissionContext(authority, { db, signal }),
});
export const workspaceAuthority = (authority: RequestAuthority, signal?: AbortSignal) => {
  const user = authority.actor.kind === "user" ? authority.actor.user : authority.actor.delegatedUser;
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
declare module "hono" {
  interface ContextVariableMap {
    notebookPermissions: NotebookPermissions;
  }
}
export const notebookPermissionMiddleware: MiddlewareHandler<AuthContext> = auth.readOnlyMiddleware(async (c, next) => {
  c.set("notebookPermissions", workspacePermissions(c));
  await next();
});
