import { getApp, sql } from "@k2b/cloud";
import {
  type Authorized,
  authorizedId,
  createPermissionContext,
  defineFactLoader,
  defineRule,
  getEffectivePermissions,
  hasPermission,
  isAppSessionActor,
  type PermissionContext,
  type PermissionLevel,
  type RequestAuthority,
  requestCaller,
} from "@k2b/cloud/server";
import { canRepairAppAccess, logger, toPgTextArray } from "@k2b/cloud/services";
import type { SQL, TransactionSQL } from "bun";
import { type CodeContext, CodeDataError, CodeOwnerUnavailableError, codeCredentialCeiling, codePerson, readCodeOwner } from "./access";
import { CodeIdSchema, type CodeOwner } from "./contracts";
import { type CodeOwnerRow, codeRowOwner } from "./owner-row";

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

type Identity = { owner: CodeOwner; appTitle: string | null; appId: string | null };
type Grants = { share: PermissionLevel; appAdmin: boolean };
type OwnerFacts = {
  personal: boolean;
  manager: boolean;
  title: string | null;
  unavailable: string | null;
  /** The Code belongs to an application that is not registered right now. */
  absent: boolean;
  ownerReaderAnswer: CodeContext["ownerReaderAnswer"];
};
type CodeFacts = OwnerFacts & { editor: boolean; reader: boolean };
type CodeEntry = {
  ownerFacts: PermissionContext<CodeEntry>["factsMany"];
  grants: (ids: readonly string[]) => Promise<ReadonlyMap<string, Grants>>;
  readOwner: typeof readCodeOwner;
  metadata: Omit<CodeContext, "authority" | "signal">;
};
export type CodeResourceContext = CodeContext & { readonly permissions: PermissionContext<CodeEntry> };

/** No operation is selected by the transport. Every rule shares this entry's identity and grant batch. */
export function createCodeResourceContext(
  context: CodeContext,
  readOwner = readCodeOwner,
  { db = sql }: { db?: SQL } = {},
): CodeResourceContext {
  return { ...context, permissions: codePermissions(context, readOwner, db) };
}

function codePermissions(
  { authority, signal, ...metadata }: CodeContext,
  readOwner: typeof readCodeOwner,
  db: SQL,
  owners?: PermissionContext<CodeEntry>,
) {
  const permissions: PermissionContext<CodeEntry> = createPermissionContext<CodeEntry>(authority, {
    app: "core",
    db,
    signal,
    entry: {
      metadata,
      readOwner,
      ownerFacts: (loader, ids) => (owners ?? permissions).factsMany(loader, ids),
      grants: (ids) => permissions.factsMany(codeGrants, ids),
    },
  });
  return permissions;
}

const canonicalize = (id: string) => (CodeIdSchema.safeParse(id).success ? id : null);
const identities = defineFactLoader<string, Identity>({
  name: "core.code.identities",
  canonicalize,
  async load(scope, ids, db) {
    codePerson({ authority: scope });
    const rows = await db<(CodeOwnerRow & { id: string })[]>`
      SELECT id, owner_kind, owner_user_id, owner_type, owner_id, owner_app_id FROM code.codes WHERE id = ANY(${toPgTextArray([...ids])}::text[])`;
    const resources = await Promise.all(
      rows.map(async (row) => {
        const owner = codeRowOwner(row);
        if (!owner) throw new CodeDataError("NOT_FOUND", "Code not found.");
        const app = owner.kind === "app" ? await getApp(owner.appId) : null;
        return { id: row.id, owner, appTitle: app?.name ?? null, appId: app?.access?.kind === "grants" ? app.id : null };
      }),
    );
    return new Map(resources.map(({ id, ...identity }) => [id, identity]));
  },
});

const codeGrants = defineFactLoader<string, Grants, CodeEntry>({
  name: "core.code.grants",
  canonicalize,
  async load(scope, ids, db, entry) {
    const resources = [...(await entry.ownerFacts(identities, ids))];
    const levels = await getEffectivePermissions(
      {
        resources: resources.flatMap(([id, { appId }]) => [
          { subject: scope.accessSubject, accessIds: sql`SELECT access_id FROM code.shares WHERE code_id = ${id}` },
          { subject: scope.accessSubject, accessIds: sql`SELECT access_id FROM auth.app_access WHERE app_id = ${appId}` },
        ]),
      },
      db,
    );
    return new Map(
      resources.map(([id], index) => [
        id,
        {
          share: levels[index * 2] ?? "none",
          appAdmin: levels[index * 2 + 1] === "admin",
        },
      ]),
    );
  },
});

const administrator = (authority: RequestAuthority) => codePerson({ authority }).roles.includes("admin") && canRepairAppAccess(authority);

// The provider deadline and administrator bypass belong to the operation. Neither changes the shared grant facts.
function ownerFacts(mode: "ordinary" | "administrative" | "preview") {
  return defineFactLoader<string, OwnerFacts, CodeEntry>({
    name: `core.code.${mode}.owner`,
    canonicalize,
    async load(authority, ids, _db, entry, signal) {
      const context = { ...entry.metadata, authority, signal };
      const person = codePerson(context);
      const resources = await entry.ownerFacts(identities, ids);
      const result = new Map<string, OwnerFacts>();
      for (const [id, { owner, appTitle }] of resources) {
        let title = appTitle;
        let ownerReaderAnswer: CodeContext["ownerReaderAnswer"] = null;
        let unavailable: string | null = null;
        let manager = owner.kind === "person" && owner.userId === person.id;
        if (owner.kind === "resource" && !(mode === "administrative" && administrator(authority))) {
          try {
            const answer = mode === "preview" ? await previewOwner(owner, context, entry.readOwner) : await entry.readOwner(owner, context);
            if (answer) {
              ownerReaderAnswer = { ref: owner.ref, ...answer };
              title = answer.title;
              manager = answer.admin;
            }
          } catch (error) {
            if (!(error instanceof CodeOwnerUnavailableError)) throw error;
            unavailable = error.message;
          }
        }
        const absent = owner.kind === "app" && appTitle === null;
        result.set(id, { personal: owner.kind === "person", manager, title, unavailable, absent, ownerReaderAnswer });
      }
      return result;
    },
  });
}
const ordinaryOwner = ownerFacts("ordinary");
const administrativeOwner = ownerFacts("administrative");

function codeFacts(loader: typeof ordinaryOwner) {
  return defineFactLoader<string, CodeFacts, CodeEntry>({
    name: loader.name + ".access",
    canonicalize,
    async load(authority, ids, _db, entry) {
      // A share may change while a remote owner is answering.
      const owners = await entry.ownerFacts(loader, ids);
      const grants = await entry.grants([...owners.keys()]);
      const admin = codePerson({ authority }).roles.includes("admin");
      const result = new Map<string, CodeFacts>();
      for (const [id, owner] of owners) {
        const { share, appAdmin } = grants.get(id)!;
        const manager = owner.manager || appAdmin;
        const editor = manager || hasPermission(share, "write");
        const reader = editor || hasPermission(share, "read") || admin;
        result.set(id, { ...owner, manager, editor, reader });
      }
      return result;
    },
  });
}
const ordinary = codeFacts(ordinaryOwner);
const administrative = codeFacts(administrativeOwner);
const preview = codeFacts(ownerFacts("preview"));

function edit(facts: CodeFacts, authority: RequestAuthority): PermissionLevel {
  if (facts.editor) return codeCredentialCeiling({ authority });
  if (facts.unavailable !== null) throw new CodeOwnerUnavailableError(facts.unavailable);
  return "none";
}
function manage(facts: CodeFacts, authority: RequestAuthority): PermissionLevel {
  return administrator(authority) ? codeCredentialCeiling({ authority }) : edit(facts, authority);
}
function activate(facts: CodeFacts, authority: RequestAuthority): PermissionLevel {
  return facts.personal ? edit(facts, authority) : manage(facts, authority);
}

export const codeView = defineRule({
  name: "core.code.view",
  loader: ordinary,
  decide(facts) {
    if (!facts.reader && facts.unavailable !== null) throw new CodeOwnerUnavailableError(facts.unavailable);
    return facts.reader ? "read" : "none";
  },
});
// After an ordinary read, a provider outage leaves explicit readers visible without granting editor rights.
export const codeKnownEditor = defineRule({
  name: "core.code.knownEditor",
  loader: ordinary,
  decide: (facts, authority) => (facts.editor ? codeCredentialCeiling({ authority }) : "none"),
});
export const codeEdit = defineRule({ name: "core.code.edit", loader: ordinary, decide: edit });
export const codeRun = defineRule({
  name: "core.code.execution",
  loader: administrative,
  decide: (facts, authority) => (isAppSessionActor(authority.actor) ? "none" : manage(facts, authority)),
});
export const codeDatabase = defineRule({ name: "core.code.database", loader: administrative, decide: manage });
export const codeActivation = defineRule({
  name: "core.code.activation",
  loader: administrative,
  decide: (facts, authority) =>
    isAppSessionActor(authority.actor) ||
    requestCaller(authority).account.kind !== "person" ||
    !["session", "oauth"].includes(authority.credentialKind)
      ? "none"
      : activate(facts, authority),
});
export const codeActivationPreview = defineRule({ name: "core.code.activationPreview", loader: preview, decide: activate });
export const codeOwner = defineRule({
  name: "core.code.owner",
  loader: administrative,
  decide: (facts, authority) => (facts.manager ? codeCredentialCeiling({ authority }) : "none"),
});

/**
 * The same questions inside a transaction, with grants that are read again through it. `context` may bring a newer sign-in
 * of the same person; what the application of the owner answered to `before` still counts, because nobody asks another
 * application while holding locks.
 */
export const codeContextInTransaction = (context: CodeContext, before: CodeResourceContext, tx: SQL): CodeResourceContext => ({
  ...context,
  permissions: codePermissions(context, readCodeOwner, tx, before.permissions),
});

/** Resolve the provider before opening the transaction. Only its identity and answer are reused inside it. */
export async function withCodeWrite<T>(
  context: CodeResourceContext,
  rule: typeof codeEdit | typeof codeDatabase,
  id: string,
  write: (codeId: string, tx: TransactionSQL) => Promise<T>,
) {
  codePerson(context, true);
  const owner = await context.permissions.facts(rule === codeDatabase ? administrativeOwner : ordinaryOwner, id);
  if (!owner) throw new CodeDataError("NOT_FOUND", "Code not found.");
  return sql.begin(async (tx) => {
    const local = codePermissions(context, readCodeOwner, tx, context.permissions);
    const proof = await local.require(rule, id, "write");
    if (!proof.ok) throw new CodeDataError("NOT_FOUND", "Code not found.");
    return write(authorizedId(proof.data, rule, "write"), tx);
  });
}

export async function requireCodeView(id: string, context: CodeResourceContext) {
  codePerson(context);
  const proof = await context.permissions.require(codeView, id, "read");
  if (!proof.ok) throw new CodeDataError("NOT_FOUND", "Code not found.");
  return proof.data;
}
export async function requireCodeEdit(id: string, context: CodeResourceContext) {
  codePerson(context, true);
  const proof = await context.permissions.require(codeEdit, id, "write");
  if (!proof.ok) throw new CodeDataError("NOT_FOUND", "Code not found.");
  return proof.data;
}
export async function codePresentation(proof: Authorized<typeof codeView, "read">, context: CodeResourceContext) {
  const id = authorizedId(proof, codeView, "read");
  const facts = await context.permissions.facts(ordinary, id);
  if (!facts) throw new CodeDataError("NOT_FOUND", "Code not found.");
  context.ownerReaderAnswer = facts.ownerReaderAnswer;
  if (facts.unavailable !== null && !facts.editor)
    logger("core:code-owner").warn("Code owner unavailable; retaining existing reader access", { codeId: id });
  return { title: facts.title, editor: facts.editor };
}
export async function activationPresentation(proof: Authorized<typeof codeActivationPreview, "write">, context: CodeResourceContext) {
  const facts = await context.permissions.facts(preview, authorizedId(proof, codeActivationPreview, "write"));
  if (!facts) throw new CodeDataError("NOT_FOUND", "Code not found.");
  return { title: facts.title, editor: facts.editor };
}
export async function requireCodeOwner(id: string, context: CodeResourceContext) {
  const proof = await context.permissions.require(codeOwner, id, "write");
  if (!proof.ok) {
    const facts = await context.permissions.facts(administrative, id);
    if (facts?.unavailable != null) throw new CodeOwnerUnavailableError(facts.unavailable);
    if (facts?.absent) throw new CodeOwnerUnavailableError("Code owner application is not registered");
  }
  return proof;
}
