import { getApp, sql } from "@k2b/cloud";
import { type PermissionSet, requirePermission, resolvePermissionSet } from "@k2b/cloud/server";
import {
  type CodeContext,
  CodeDataError,
  CodeOwnerUnavailableError,
  codeCredentialCeiling,
  codePermissionFromGrant,
  codePerson,
  readCodeOwner,
} from "./access";
import { type CodeRow, codeRowOwner } from "./store";

/** One entry's resource-exact authority and verified owner presentation. */
export type CodeResourceContext = CodeContext & {
  readonly permissions: PermissionSet<"code" | "source">;
  readonly ownerTitle: string | null;
};

/** API, capability, SSR and job entries call this once before loading domain data. */
export async function resolveCodePermissions(
  codeId: string,
  context: CodeContext,
  operation: "read" | "source" | "write",
): Promise<CodeResourceContext> {
  const person = codePerson(context, operation === "write");
  const [identity] = await sql<Pick<CodeRow, "id" | "owner_kind" | "owner_user_id" | "owner_type" | "owner_id" | "owner_app_id">[]>`
    SELECT id, owner_kind, owner_user_id, owner_type, owner_id, owner_app_id FROM code.codes WHERE id = ${codeId}
  `;
  const owner = identity && codeRowOwner(identity);
  if (!owner) throw new CodeDataError("NOT_FOUND", "Code not found.");
  const app = owner.kind === "app" ? await getApp(owner.appId) : null;
  const ownerAppId = app?.access?.kind === "grants" ? app.id : null;
  let presentation: Awaited<ReturnType<typeof readCodeOwner>> = app ? { title: app.name, admin: false } : null;
  let unavailable: CodeOwnerUnavailableError | undefined;
  if (owner.kind === "resource") {
    try {
      presentation = await readCodeOwner(owner, context);
    } catch (error) {
      if (!(error instanceof CodeOwnerUnavailableError)) throw error;
      unavailable = error;
    }
  }
  const editor = (owner.kind === "person" && owner.userId === person.id) || presentation?.admin === true;
  const permissions = await resolvePermissionSet(
    { accessSubject: context.authority.accessSubject, ceiling: codeCredentialCeiling(context) },
    {
      code: {
        grants: sql`SELECT access_id FROM code.shares WHERE code_id = ${codeId}
          UNION ALL SELECT j.access_id FROM auth.app_access j JOIN auth.access a ON a.id=j.access_id
          WHERE j.app_id=${ownerAppId} AND a.permission='admin'`,
        atLeast: editor ? "write" : person.roles.includes("admin") ? "read" : "none",
      },
      source: {
        grants: sql`SELECT s.access_id FROM code.shares s JOIN auth.access a ON a.id = s.access_id
          WHERE s.code_id = ${codeId} AND a.permission IN ('write', 'admin')
          UNION ALL SELECT j.access_id FROM auth.app_access j JOIN auth.access a ON a.id=j.access_id
          WHERE j.app_id=${ownerAppId} AND a.permission='admin'`,
        atLeast: editor ? "read" : "none",
      },
    },
  );
  // Keep the existing owner-unavailable and grant-precedence rules after the one grant statement.
  const permission = await codePermissionFromGrant(
    { id: codeId, owner },
    context,
    requirePermission(permissions, "source", "read").ok ? "write" : requirePermission(permissions, "code", "read").ok ? "read" : "none",
    operation === "read" ? "read" : "edit",
    async () => {
      if (unavailable) throw unavailable;
      return presentation;
    },
  );
  if (!permission || (operation !== "read" && permission !== "editor")) throw new CodeDataError("NOT_FOUND", "Code not found.");
  return {
    ...context,
    permissions,
    ownerTitle: presentation?.title ?? null,
    ...(owner.kind === "resource" && presentation ? { ownerReaderAnswer: { ref: owner.ref, ...presentation } } : {}),
  };
}
