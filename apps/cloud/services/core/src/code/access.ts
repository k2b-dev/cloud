import { getApp, sql } from "@k2b/cloud";
import { getCapabilityCatalogApp, invokeCapabilityWithDataSchema } from "@k2b/cloud/capabilities/server";
import {
  type CapabilityExecutionContext,
  CloudResourceReaderViewSchema,
  type CloudResourceRef,
  cloudResourceRefAppId,
  codeOwnerRead,
  resolveCapabilityResourceReader,
  type User,
} from "@k2b/cloud/contracts";
import type { LiveViewer } from "@k2b/cloud/events";
import {
  codeAccountPresenter,
  createPermissionContext,
  credentialScopeCeiling,
  getEffectivePermissions,
  grantRule,
  hasCredentialScope,
  hasPermission,
  type PermissionLevel,
  type RequestAuthority,
  requestCaller,
} from "@k2b/cloud/server";
import { logger } from "@k2b/cloud/services";
import type { AuditActor } from "@k2b/cloud/services/audit";
import { z } from "zod";
import type { Code, CodeOwner, CodePermission } from "./contracts";
import { codeAccountName, managedForCode } from "./service-account";

/** All Code reads and writes retain the caller's credential ceiling. No ambient user field is authority. */
export type CodeContext = {
  authority: RequestAuthority;
  locale?: string;
  signal?: AbortSignal;
  requestId?: string;
  /** Under a capability invocation, the one way to ask another app: an invocation cannot be exchanged for a new one. */
  query?: CapabilityExecutionContext["query"];
  /** Authenticated submission provenance; chat tools set this from their actual conversation. */
  submissionOrigin?: import("./review-contracts").CodeSubmissionOrigin;
  /** Set only by the authenticated, scoped review turn. Checked under the Code lock at submit. */
  reviewTurn?: { versionId: string; turnId: string };
  /** One read-model load may reuse its owner reader answer for the same target, never another identity or request. */
  ownerReaderAnswer?: { ref: { type: string; id: string }; title: string; admin: boolean; href?: string } | null;
  /** One overview request shares its catalog lookup per provider; never retained across viewers or requests. */
  ownerCatalogs?: Map<string, ReturnType<typeof getCapabilityCatalogApp>>;
};
export class CodeDataError extends Error {
  constructor(
    readonly code: "FORBIDDEN" | "NOT_FOUND" | "BAD_INPUT" | "CONFLICT" | "code_guests_cannot_author",
    message: string,
  ) {
    super(message);
  }
}
/** An owner provider could not answer; existing reader grants remain usable. */
export class CodeOwnerUnavailableError extends Error {}

const upToWrite = (signIn: Parameters<typeof credentialScopeCeiling>[0]): PermissionLevel => {
  const ceiling = credentialScopeCeiling(signIn, "core");
  return ceiling === "admin" ? "write" : ceiling;
};

/**
 * Code editor operations use Write; editor-only source reads retain Read credentials. Under a mandate the limit of the
 * sign-in that gave the order counts as that sign-in itself would.
 */
export const codeCredentialCeiling = (context: CodeContext): PermissionLevel => {
  const limit = context.authority.actor.delegation?.signInLimit;
  const own = ownCredentialCeiling(context);
  if (!limit) return own;
  const limited = upToWrite({ credentialKind: limit.kind, scopes: limit.scopes });
  return hasPermission(own, limited) ? limited : own;
};

const ownCredentialCeiling = ({ authority }: CodeContext): PermissionLevel => {
  const credential = authority.credentialKind === "invocation" ? authority.actor.delegation?.credentialKind : authority.credentialKind;
  if (credential === "session" || credential === "mandate") return "write";
  // Only a key can be without a limit. Everything else, also a credential that nobody knows, has the scopes of the call.
  if (credential === "api_key") return (["write", "read"] as const).find((level) => hasCredentialScope(authority, "core", level)) ?? "none";
  return upToWrite({ credentialKind: "oauth", scopes: authority.scopes });
};

/** One canonical management projection per app/batch. Undefined retains older providers' individual readers. */
export async function readCodeOwners(refs: CloudResourceRef[], context: CodeContext) {
  const { owners } = codeOwnerRead.input.parse({ owners: refs });
  codePerson(context);
  if (context.authority.credentialKind === "invocation") throw new CodeDataError("FORBIDDEN", "Use the top-level Code overview transport.");
  const appId = cloudResourceRefAppId(owners[0]!);
  if (owners.some((ref) => cloudResourceRefAppId(ref) !== appId))
    throw new CodeDataError("BAD_INPUT", "One owner application is required.");
  let catalogRead = context.ownerCatalogs?.get(appId);
  if (!catalogRead) {
    catalogRead = getCapabilityCatalogApp(appId, context.locale, context.authority);
    context.ownerCatalogs?.set(appId, catalogRead);
  }
  const catalog = await catalogRead;
  const answers = new Map<string, { title: string; admin: boolean }>();
  if (!catalog.ok) {
    if (["FORBIDDEN", "NOT_FOUND", "APP_ACCESS_DENIED"].includes(catalog.error.code)) return answers;
    throw new CodeOwnerUnavailableError("Code owner provider unavailable");
  }
  const manifest = catalog.data?.manifest;
  const reader = manifest?.code?.ownerRead;
  if (!reader) return undefined;
  const declared = owners.filter((ref) => manifest.code?.owners.some((type) => ref.type === `${appId}.${type}`));
  if (!declared.length) return answers;
  const result = await invokeCapabilityWithDataSchema(
    { appId, capabilityId: reader, kind: "query", input: { owners: declared } },
    codeOwnerRead.data,
    {
      authority: context.authority,
      locale: context.locale,
      signal: context.signal,
      requestId: context.requestId,
    },
  );
  if (!result.ok) {
    if (["FORBIDDEN", "NOT_FOUND", "APP_ACCESS_DENIED"].includes(result.error.code)) return answers;
    throw new CodeOwnerUnavailableError(`Code owner reader unavailable: ${result.error.code}`);
  }
  const requested = new Set(declared.map((ref) => JSON.stringify(ref)));
  for (const item of result.data.data.items) {
    const key = JSON.stringify(item.ref);
    if (!requested.has(key) || answers.has(key)) throw new CodeOwnerUnavailableError("Invalid Code owner projection");
    answers.set(key, { title: item.title, admin: true });
  }
  return answers;
}

/** Code accounts themselves have no management/query surface, even if accidentally given a grant. */
export const codePerson = (context: CodeContext, write = false) => {
  const { authority } = context;
  context.signal?.throwIfAborted();
  // A key that uses all rights of a person counts as that person; an account with rights of its own has no person.
  const { person: user } = requestCaller(authority);
  if (
    !user ||
    authority.accessSubject.type !== "user" ||
    authority.accessSubject.userId !== user.id ||
    (authority.actor.kind === "service_account" && authority.actor.serviceAccount.status !== "active")
  )
    throw new CodeDataError("FORBIDDEN", "Code requires a person.");
  const ceiling = codeCredentialCeiling(context);
  if (ceiling === "none" || (write && ceiling !== "write")) throw new CodeDataError("FORBIDDEN", "Credential does not allow Code access.");
  return user;
};

/** Who acts, for an entry of the audit log: the person whose rights apply and the account that used them. */
export const codeAuditActor = (context: CodeContext): AuditActor => {
  const { id, uid, provider, roles } = codePerson(context);
  const { account } = requestCaller(context.authority);
  return { userId: id, uid, provider, roles, account: { kind: account.kind, id: account.id } };
};

// Ownership is a fact about the person. Reading it does not authorize an administrative operation.
const ownerApp = grantRule({
  name: "core.code.ownerApp",
  canonicalize: (id) => id || null,
  accessIds: (id) => sql`SELECT aa.access_id FROM auth.app_access aa JOIN auth.access a ON a.id = aa.access_id
    WHERE aa.app_id = ${id} AND a.permission = 'admin'`,
});

type CodeOwnerAnswer = { title: string; admin: boolean; href?: string } | null;

/** `absent`: the application of the owner is not registered, so nobody was asked. */
const askCodeOwner = async (owner: CodeOwner, context: CodeContext): Promise<CodeOwnerAnswer | "absent"> => {
  if (owner.kind === "person") {
    const user = codePerson(context);
    return user.id === owner.userId ? { title: user.displayName || user.uid, admin: true } : null;
  }
  if (owner.kind === "app") {
    const app = await getApp(owner.appId);
    if (!app) return "absent";
    const admin =
      app.access?.kind === "grants" &&
      (await createPermissionContext(context.authority, { app: "core", signal: context.signal }).require(ownerApp, app.id, "read")).ok;
    return { title: app.name, admin };
  }
  const previous = context.ownerReaderAnswer;
  if (previous && previous.ref.type === owner.ref.type && previous.ref.id === owner.ref.id)
    return { title: previous.title, admin: previous.admin, ...(previous.href ? { href: previous.href } : {}) };
  const appId = cloudResourceRefAppId(owner.ref);
  let catalogRead = context.ownerCatalogs?.get(appId);
  if (!catalogRead) {
    catalogRead = getCapabilityCatalogApp(appId, context.locale, context.authority);
    context.ownerCatalogs?.set(appId, catalogRead);
  }
  const catalog = await catalogRead;
  if (!catalog.ok) {
    if (["FORBIDDEN", "NOT_FOUND", "APP_ACCESS_DENIED"].includes(catalog.error.code)) return null;
    throw new CodeOwnerUnavailableError("Code owner provider unavailable");
  }
  if (catalog.absent) return "absent";
  const reader = catalog.data && resolveCapabilityResourceReader(catalog.data.manifest, owner.ref);
  if (!reader) return null;
  const schema = z.object({ view: CloudResourceReaderViewSchema });
  const result =
    context.authority.credentialKind === "invocation" && context.query
      ? await context.query({ appId, capabilityId: reader.localId, input: { id: owner.ref.id }, signal: context.signal }, schema)
      : await invokeCapabilityWithDataSchema({ appId, capabilityId: reader.localId, kind: "query", input: { id: owner.ref.id } }, schema, {
          authority: context.authority,
          locale: context.locale,
          signal: context.signal,
          requestId: context.requestId,
        });
  if (!result.ok) {
    if (["FORBIDDEN", "NOT_FOUND", "APP_ACCESS_DENIED"].includes(result.error.code)) return null;
    throw new CodeOwnerUnavailableError("Code owner reader unavailable");
  }
  const href = result.data.links?.find((link) => link.rel === "open")?.href;
  if (context.ownerReaderAnswer !== undefined)
    context.ownerReaderAnswer = {
      ref: owner.ref,
      title: result.data.data.view.title,
      admin: result.data.data.view.permission === "admin",
      ...(href ? { href } : {}),
    };
  return { title: result.data.data.view.title, admin: result.data.data.view.permission === "admin", ...(href ? { href } : {}) };
};

/** Resolve the resource's current title and permission through its canonical reader under this exact authority. */
export const readCodeOwner = async (owner: CodeOwner, context: CodeContext): Promise<CodeOwnerAnswer> => {
  const answer = await askCodeOwner(owner, context);
  return answer === "absent" ? null : answer;
};

/** For a decision that is kept: an application that is not registered did not say no, so this throws like any outage. */
export const readAnsweringCodeOwner = async (owner: CodeOwner, context: CodeContext): Promise<CodeOwnerAnswer> => {
  const answer = await askCodeOwner(owner, context);
  if (answer === "absent") throw new CodeOwnerUnavailableError("Code owner application is not registered");
  return answer;
};

/** Who looks at a Code page, as hosting resolved the request; any part is missing for a visitor without an account. */
export type CodePageViewerAuthority = Partial<Pick<RequestAuthority, "actor" | "accessSubject" | "credentialKind">>;

/** The signed-in person who opened a Code page in their own browser session, also a guest. A program is never one. */
export const codePageVisitor = ({ actor, accessSubject, credentialKind }: CodePageViewerAuthority): User | null => {
  if (credentialKind !== "session" || !actor || accessSubject?.type !== "user") return null;
  const { person } = requestCaller({ actor, accessSubject, credentialKind, scopes: [] });
  return person?.id === accessSubject.userId ? person : null;
};

/** A member of this Cloud on a Code page: a signed-in person in their own browser session who is not a guest. */
export const isCodePageMember = ({ actor, accessSubject, credentialKind }: CodePageViewerAuthority): boolean =>
  codePageVisitor({ actor, accessSubject, credentialKind })?.profile === "user";

/**
 * F26: members may read the name of the person who owns a Code page they open, on its label and its card. Visitors
 * without an account, guests and workload credentials never do. This is the only way a person's name reaches someone
 * else; `readCodeOwner` keeps naming a person only to that person, also to readers of the Code.
 */
export const codePageOwnerPersonName = (viewer: CodePageViewerAuthority, name: string | null): string | null =>
  isCodePageMember(viewer) && name ? name : null;

/** Batch reads supply a grant resolved by the platform principal predicate in their own grouped statement. */
export const codePermissionFromGrant = async (
  code: Pick<Code, "id" | "owner">,
  context: CodeContext,
  permission: PermissionLevel,
  ownerCheck: "read" | "edit" | "skip" = "read",
  readOwner: typeof readCodeOwner = readCodeOwner,
): Promise<CodePermission | null> => {
  const user = codePerson(context);
  const cloudAdmin = user.roles.includes("admin");
  if (code.owner.kind === "person" && code.owner.userId === user.id) return "editor";
  if (permission === "write" || permission === "admin") return "editor";
  if (code.owner.kind !== "person" && ownerCheck !== "skip") {
    try {
      const owner = await readOwner(code.owner, context);
      if (owner?.admin) return "editor";
    } catch (error) {
      if (!(error instanceof CodeOwnerUnavailableError) || ownerCheck === "edit" || (permission !== "read" && !cloudAdmin)) throw error;
      logger("core:code-owner").warn("Code owner unavailable; retaining existing reader access", { codeId: code.id });
    }
  }
  return permission === "read" || cloudAdmin ? "reader" : null;
};
/**
 * Admission and reauthorization use the canonical owner reader, never event delivery.
 * Owner administration has no complete Core access feed; the channel opts into the live engine's
 * ten-second reauthorize sweep (LIVE_LIMITS.sweepMs) to pick up its revocation.
 */
export const codeLiveReaders = async (
  code: Code,
  viewers: readonly LiveViewer[],
  readOwner: typeof readCodeOwner = readCodeOwner,
  editorsOnly = false,
): Promise<ReadonlySet<string>> => {
  const allowed = new Set<string>();
  const shared: { viewer: LiveViewer; context: CodeContext }[] = [];
  for (const viewer of viewers) {
    try {
      const { actor, accessSubject } = viewer;
      const scopes = [...viewer.scopes];
      // A LiveViewer does not name its sign-in. Its ID distinguishes sessions from scope-limited credentials, even with
      // empty scopes, and only a service account signs in with a key.
      const { account } = requestCaller({ actor, accessSubject, scopes, credentialKind: "invocation" });
      const oauth = account.kind === "person" ? viewer.id.includes(":scopes=") : "oauthClientId" in actor && actor.oauthClientId;
      const credentialKind = oauth ? "oauth" : account.kind === "person" ? "session" : "api_key";
      const context: CodeContext = { authority: { actor, accessSubject, scopes, credentialKind } };
      const user = codePerson(context);
      if ((code.owner.kind === "person" && code.owner.userId === user.id) || (!editorsOnly && user.roles.includes("admin")))
        allowed.add(viewer.id);
      else shared.push({ viewer, context });
    } catch (error) {
      if (!(error instanceof CodeDataError)) throw error;
    }
  }
  const permissions = await getEffectivePermissions({
    accessIds: sql`SELECT access_id FROM code.shares WHERE code_id=${code.id}`,
    subjects: shared.map(({ viewer }) => viewer.accessSubject),
  });
  // Bound owner-provider fan-out per batch to the live engine's eight-call authorization budget.
  const ownerReadConcurrency = 8;
  for (let start = 0; start < shared.length; start += ownerReadConcurrency) {
    await Promise.all(
      shared.slice(start, start + ownerReadConcurrency).map(async ({ viewer, context }, offset) => {
        if ((editorsOnly ? ["write", "admin"] : ["read", "write", "admin"]).includes(permissions[start + offset] ?? "none")) {
          allowed.add(viewer.id);
          return;
        }
        if (code.owner.kind === "person") return;
        try {
          if ((await readOwner(code.owner, context))?.admin) allowed.add(viewer.id);
        } catch (error) {
          // Existing reader grants were retained above; an unavailable owner cannot grant new access.
          if (!(error instanceof CodeOwnerUnavailableError)) throw error;
        }
      }),
    );
  }
  return allowed;
};
/** Outside a locally authorized target rights list, resource Code is named only by its type. */
export const codeAccountDisplayName = async (code: Code, context: CodeContext): Promise<string | null> => {
  codePerson(context);
  if (!code.serviceAccountId) return null;
  const [account] = await sql<{ title: string | null; status: string }[]>`
    SELECT title,status FROM auth.service_accounts WHERE id=${code.serviceAccountId}::uuid AND ${managedForCode(code.id)}`;
  if (!account || code.owner.kind === "person") return null;
  return (await codeAccountPresenter({ locale: context.locale })({ ...account, name: codeAccountName(code.owner) })).displayName;
};
