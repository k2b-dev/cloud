import { getApp, sql } from "@k2b/cloud";
import { buildAccessPrincipalCondition, type PermissionLevel } from "@k2b/cloud/server";
import { type CodeContext, codePermissionFromGrant, readCodeOwner } from "./access";
import type { Code } from "./contracts";
import type { CodeRow } from "./store";

export type CodeProjectionCandidate = Pick<CodeRow, "id" | "owner_kind" | "owner_user_id" | "owner_type" | "owner_id" | "owner_app_id"> & {
  permission: PermissionLevel;
  app_admin: boolean;
};

/** A lateral projection for code.codes c: one principal predicate for the whole candidate window. */
export function codeProjectionGrants(context: CodeContext) {
  const principal = buildAccessPrincipalCondition({
    subject: context.authority.accessSubject,
    columns: {
      userId: sql`a.user_id`,
      groupId: sql`a.group_id`,
      serviceAccountId: sql`a.service_account_id`,
      authenticatedOnly: sql`a.authenticated_only`,
      basisId: sql`a.basis_id`,
      basisInherited: sql`a.basis_inherited`,
      // Code is shared with people and groups only, and access to an application is never public.
      permission: null,
    },
  });
  return sql`SELECT COALESCE((SELECT a.permission FROM code.shares j JOIN auth.access a ON a.id=j.access_id
      WHERE j.code_id=c.id AND ${principal} ORDER BY a.permission DESC LIMIT 1), 'none'::auth.permission_level) AS permission,
    EXISTS(SELECT 1 FROM auth.app_access j JOIN auth.access a ON a.id=j.access_id
      WHERE c.owner_kind='app' AND j.app_id=c.owner_app_id AND a.permission='admin' AND ${principal}) AS app_admin`;
}

/** Provider facts refine the SQL grant projection; no grant queries run per candidate. */
export function codeProjectionPermission(
  code: Pick<Code, "id" | "owner">,
  context: CodeContext,
  grants: Pick<CodeProjectionCandidate, "permission" | "app_admin">,
  readOwner: typeof readCodeOwner = readCodeOwner,
) {
  return codePermissionFromGrant(code, context, grants.permission, "read", async (owner, ctx) => {
    if (owner.kind !== "app") return readOwner(owner, ctx);
    const app = await getApp(owner.appId);
    return app ? { title: app.name, admin: app.access?.kind === "grants" && grants.app_admin } : null;
  });
}
