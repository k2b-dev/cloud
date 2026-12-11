import { getApp, sql } from "@k2b/cloud";
import { isAppSessionActor, type PermissionSet, requirePermission, resolvePermissionSet } from "@k2b/cloud/server";
import { canRepairAppAccess } from "@k2b/cloud/services";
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
  readonly permissions: PermissionSet<"code" | "source" | "owner">;
  readonly ownerTitle: string | null;
  readonly ownerUnavailable: CodeOwnerUnavailableError | null;
};

/** A place name is a hint; preview admission still uses the resolved grants if this reader is unavailable. */
const CODE_PREVIEW_PLACE_TIMEOUT_MS = 1_000;
async function previewOwner(owner: Parameters<typeof readCodeOwner>[0], context: CodeContext, reader: typeof readCodeOwner) {
  context.signal?.throwIfAborted();
  const signal = context.signal
    ? AbortSignal.any([context.signal, AbortSignal.timeout(CODE_PREVIEW_PLACE_TIMEOUT_MS)])
    : AbortSignal.timeout(CODE_PREVIEW_PLACE_TIMEOUT_MS);
  const stopped = Promise.withResolvers<never>();
  const stop = () =>
    stopped.reject(context.signal?.aborted ? context.signal.reason : new CodeOwnerUnavailableError("Code owner reader timed out"));
  signal.addEventListener("abort", stop, { once: true });
  try {
    return await Promise.race([reader(owner, { ...context, signal }), stopped.promise]);
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

/** API, capability, SSR and job entries call this once before loading domain data. */
export async function resolveCodePermissions(
  codeId: string,
  context: CodeContext,
  operation: "read" | "source" | "write" | "execution" | "database" | "activation" | "activationPreview",
  ownerReader: typeof readCodeOwner = readCodeOwner,
): Promise<CodeResourceContext> {
  const person = codePerson(context, operation !== "read" && operation !== "source");
  if (operation === "execution" && isAppSessionActor(context.authority.actor))
    throw new CodeDataError("FORBIDDEN", "Phone sessions cannot change Code execution authority.");
  if (
    operation === "activation" &&
    (isAppSessionActor(context.authority.actor) ||
      context.authority.actor.kind !== "user" ||
      !["session", "oauth"].includes(context.authority.credentialKind))
  )
    throw new CodeDataError(
      "FORBIDDEN",
      "Only a browser session or a personal OAuth credential can activate Code; phone sessions cannot activate.",
    );
  const [identity] = await sql<Pick<CodeRow, "id" | "owner_kind" | "owner_user_id" | "owner_type" | "owner_id" | "owner_app_id">[]>`
    SELECT id, owner_kind, owner_user_id, owner_type, owner_id, owner_app_id FROM code.codes WHERE id = ${codeId}
  `;
  const owner = identity && codeRowOwner(identity);
  if (!owner) throw new CodeDataError("NOT_FOUND", "Code not found.");
  const administrator =
    person.roles.includes("admin") &&
    canRepairAppAccess(context.authority) &&
    (operation === "execution" ||
      operation === "database" ||
      ((operation === "activation" || operation === "activationPreview") && owner.kind !== "person"));
  const app = owner.kind === "app" ? await getApp(owner.appId) : null;
  const ownerAppId = app?.access?.kind === "grants" ? app.id : null;
  let presentation: Awaited<ReturnType<typeof readCodeOwner>> = app ? { title: app.name, admin: false } : null;
  let unavailable: CodeOwnerUnavailableError | undefined;
  if (owner.kind === "resource" && (!administrator || operation === "activationPreview")) {
    try {
      presentation =
        operation === "activationPreview" ? await previewOwner(owner, context, ownerReader) : await ownerReader(owner, context);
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
        atLeast: editor || administrator ? "write" : person.roles.includes("admin") ? "read" : "none",
      },
      source: {
        grants: sql`SELECT s.access_id FROM code.shares s JOIN auth.access a ON a.id = s.access_id
          WHERE s.code_id = ${codeId} AND a.permission IN ('write', 'admin')
          UNION ALL SELECT j.access_id FROM auth.app_access j JOIN auth.access a ON a.id=j.access_id
          WHERE j.app_id=${ownerAppId} AND a.permission='admin'`,
        atLeast: editor ? "read" : "none",
      },
      owner: {
        grants: sql`SELECT j.access_id FROM auth.app_access j JOIN auth.access a ON a.id=j.access_id
          WHERE j.app_id=${ownerAppId} AND a.permission='admin'`,
        atLeast: editor ? "write" : "none",
      },
    },
  );
  // Keep the existing owner-unavailable and grant-precedence rules after the one grant statement.
  const permission = administrator
    ? "editor"
    : await codePermissionFromGrant(
        { id: codeId, owner },
        context,
        requirePermission(permissions, "source", "read").ok ? "write" : requirePermission(permissions, "code", "read").ok ? "read" : "none",
        operation === "read" ? "read" : "edit",
        async () => {
          if (unavailable) throw unavailable;
          return presentation;
        },
      );
  if (!administrator && (!permission || (operation !== "read" && permission !== "editor")))
    throw new CodeDataError("NOT_FOUND", "Code not found.");
  return {
    ...context,
    permissions,
    ownerTitle: presentation?.title ?? null,
    ownerUnavailable: unavailable ?? null,
    ...(owner.kind === "resource" && presentation ? { ownerReaderAnswer: { ref: owner.ref, ...presentation } } : {}),
  };
}
