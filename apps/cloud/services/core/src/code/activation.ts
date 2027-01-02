import { getApp, sql } from "@k2b/cloud";
import { type CodeCheckedVersionManifest, CodeCheckedVersionManifestSchema, cloudResourceRefAppId } from "@k2b/cloud/contracts";
import { authorizedId, isAppSessionActor, type RequestAuthority, requestCaller } from "@k2b/cloud/server";
import { accounts, audit, canRepairAppAccess, coreSettings, isAccountAllowed } from "@k2b/cloud/services";
import { isNestedSourceCurrent } from "@k2b/cloud/services/identity";
import { mandates } from "@k2b/cloud/services/mandates";
import { catalogCache, describeOperations, describeTarget } from "@k2b/cloud/ssr/code-page/load";
import { codeActivationRows, codeDynamicOperations } from "@k2b/cloud/ssr/code-page/targets";
import type { SQL } from "bun";
import { z } from "zod";
import {
  type CodeContext,
  CodeDataError,
  CodeOwnerUnavailableError,
  codeAuditActor,
  codePerson,
  readAnsweringCodeOwner,
  type readCodeOwner,
} from "./access";
import {
  type CodeActivation,
  type CodeActivationFailure,
  CodeActivationFailureSchema,
  type CodeActivationPreview,
  codeActivationContracts,
} from "./activation-contracts";
import { activationReason } from "./activation-messages";
import { describeCodeAutomations } from "./automation-view";
import type { Code } from "./contracts";
import { CodeEventPlaceError, CodeEventPlaceUnavailableError, requireCodeEventAccess } from "./event-access";
import { syncCodeEventSubscriptions } from "./event-subscriptions";
import { wasAppRemoved } from "./owner-check";
import { describeCodePages } from "./page-links";
import {
  activationPresentation,
  type CodeResourceContext,
  codeActivation,
  codeActivationPreview,
  codeContextInTransaction,
  createCodeResourceContext,
  requireCodeOwner,
  requireCodeView,
} from "./permissions";
import { enqueueCodeReviewChat } from "./review-chat-state";
import { findCode, lockCode } from "./store";
import type { CodeVersionBinding } from "./version-contracts";
import { CodeVersionEvidenceSchema } from "./version-evidence";
import {
  CodeVersionError,
  codeVersionReadiness,
  decideCodeVersion,
  recordCodeVersionBaseline,
  requireCodeVersionApproval,
} from "./versions";

const savedAuthoritySchema = z
  .object({
    userId: z.uuid(),
    // Only the combined admin action pins the running predecessor through the worker's final lock.
    replaceVersionId: z.uuid().optional(),
    scopes: z.array(z.string()),
    proof: z.discriminatedUnion("kind", [
      z
        .object({
          kind: z.literal("session"),
          userId: z.uuid(),
          sid: z.uuid(),
          authEpoch: z.number().int().nonnegative(),
          expiresAt: z.iso.datetime(),
        })
        .strict(),
      z.object({ kind: z.literal("oauth"), payload: z.record(z.string(), z.unknown()) }).strict(),
    ]),
  })
  .strict();
type ActivationRow = {
  id: string;
  code_id: string;
  version_id: string;
  activating_person: string | null;
  authority: unknown;
  locale: string;
  cloud_admin: boolean;
  cancel_requested: boolean;
  state: CodeActivation["state"];
  failure: unknown;
  mandate_id: string | null;
  created_at: Date;
  updated_at: Date;
};
const storedFailure = (row: ActivationRow): CodeActivationFailure | null =>
  row.failure === null ? null : CodeActivationFailureSchema.parse(row.failure);
const receipt = (row: ActivationRow, locale: string | undefined): CodeActivation => {
  const failure = storedFailure(row);
  return {
    id: row.id,
    codeId: row.code_id,
    versionId: row.version_id,
    state: row.state,
    failure: failure && { ...failure, reason: activationReason(failure, locale) },
    mandateId: row.mandate_id,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
};
const load = async (id: string, db: SQL = sql) => (await db<ActivationRow[]>`SELECT * FROM code.activations WHERE id=${id}::uuid`)[0];
const terminal = (state: CodeActivation["state"]) => ["active", "failed", "cancelled"].includes(state);
/** The worker has no request, so its entries name the account by themselves: only a person switches Code on. */
const activatorOf = (id: string | null) => (id ? { userId: id, account: { kind: "person" as const, id } } : null);
const lockKey = (codeId: string) => `core.code.activation:${codeId}`;

/** Revocation coordinates, not a session token: current identity and credential ceiling are reloaded for every checkpoint. */
async function restoreAuthority(row: ActivationRow, db: SQL = sql): Promise<CodeContext | null> {
  // Deleting a person clears them here, before anything else about the sign-in is worth asking.
  const user = row.activating_person ? await accounts.users.get({ id: row.activating_person }, { db }) : null;
  if (!user || (user.accountExpires && Date.parse(user.accountExpires) <= Date.now()) || !(await isAccountAllowed(user, db)))
    refuse(null, "person_inactive");
  const parsed = savedAuthoritySchema.safeParse(row.authority);
  if (!parsed.success || user.id !== parsed.data.userId) return null;
  const { userId, scopes, proof } = parsed.data;
  const current = await isNestedSourceCurrent(proof, { sub: userId, credential_kind: proof.kind, principal_type: "user", scopes }, db);
  if (!current) return null;
  const authority: RequestAuthority = {
    actor: { kind: "user", user },
    accessSubject: { type: "user", userId },
    credentialKind: proof.kind,
    scopes,
    credentialProof: proof,
  };
  if (!row.cloud_admin && canRepairAppAccess(authority)) refuse(null, "authority_changed");
  return { authority, locale: row.locale, requestId: row.id };
}
/** Test effects are injected only at Core's network/revocation seams. All durable state still uses Postgres. */
export type CodeActivationDependencies = {
  restoreAuthority: typeof restoreAuthority;
  readOwner: typeof readCodeOwner;
};
const defaults: CodeActivationDependencies = { restoreAuthority, readOwner: readAnsweringCodeOwner };

function activationPerson(context: CodeContext) {
  const person = codePerson(context, true),
    { authority } = context;
  if (
    isAppSessionActor(authority.actor) ||
    requestCaller(authority).account.kind !== "person" ||
    !["session", "oauth"].includes(authority.credentialKind)
  )
    throw new CodeDataError(
      "FORBIDDEN",
      "Only a browser session or a personal OAuth credential can activate Code; phone sessions cannot activate.",
    );
  return person;
}
async function requireActivation(codeId: string, context: CodeResourceContext) {
  const person = activationPerson(context);
  const proof = await context.permissions.require(codeActivation, codeId, "write");
  if (!proof.ok) throw new CodeDataError("NOT_FOUND", "Code not found.");
  return { person, codeId: authorizedId(proof.data, codeActivation, "write") };
}
async function loadActivationCode(codeId: string, person: { id: string }, db: SQL = sql, lock = false): Promise<Code> {
  const code = lock ? await lockCode(codeId, db) : await findCode(codeId, db);
  if (!code || code.state === "deleting") throw new CodeDataError("NOT_FOUND", "Code not found.");
  if (code.owner.kind === "person" && code.owner.userId !== person.id)
    throw new CodeDataError("FORBIDDEN", "Only the personal owner can activate personal Code.");
  return code;
}
const requirePersonalBrowser = (code: Code, context: CodeContext) => {
  if (code.owner.kind === "person" && context.authority.credentialKind !== "session")
    throw new CodeDataError("FORBIDDEN", "Personal Code activation requires its owner's browser session.");
};
const previewAllowed = (context: CodeContext, code: Code): CodeActivationPreview["allowed"] => {
  const { authority } = context;
  if (isAppSessionActor(authority.actor)) return { allowed: false, reason: "phone" };
  if (code.owner.kind === "person" && authority.credentialKind !== "session") return { allowed: false, reason: "credential" };
  return requestCaller(authority).account.kind === "person" && ["session", "oauth"].includes(authority.credentialKind)
    ? { allowed: true }
    : { allowed: false, reason: "credential" };
};
/**
 * Preview version and approval state without asking any target application about rights. Only the owner's reader is
 * asked, at most once and under the viewing person's own authority, to name the Code's own place.
 */
export async function previewCodeActivation(
  raw: z.input<typeof codeActivationContracts.preview.input>,
  context: CodeResourceContext,
): Promise<CodeActivationPreview> {
  const input = codeActivationContracts.preview.input.parse(raw);
  const person = codePerson(context, true);
  const preview = await context.permissions.require(codeActivationPreview, input.codeId, "write");
  if (!preview.ok) throw new CodeDataError("NOT_FOUND", "Code not found.");
  const presentation = await activationPresentation(preview.data, context);
  const code = await loadActivationCode(authorizedId(preview.data, codeActivationPreview, "write"), person);
  const [version] = await sql<{ number: number; manifest: unknown; evidence: unknown }[]>`SELECT v.number,v.manifest,s.evidence
    FROM code.versions v LEFT JOIN code.version_submissions s ON s.version_id=v.id
    WHERE v.id=${input.versionId}::uuid AND v.code_id=${code.id}`;
  if (!version) throw new CodeDataError("NOT_FOUND", "Code version not found.");
  const [numbers] = await sql<{ latest: number; running: number | null }[]>`SELECT
      (SELECT max(number) FROM code.versions WHERE code_id=${code.id})::int AS latest,
      (SELECT number FROM code.versions WHERE id=${code.activeVersionId}::uuid)::int AS running`;
  const allowed = previewAllowed(context, code);
  const manifest = CodeCheckedVersionManifestSchema.safeParse(version.manifest);
  const catalog = catalogCache(context.locale ?? "en");
  // Event places are named as the Code page names them: no target app is asked.
  const owner = code.owner.kind === "resource" ? { ref: code.owner.ref, title: "" } : { codeId: code.id };
  const pageLinks =
    manifest.success && code.state === "active" && code.activeVersionId === input.versionId
      ? describeCodePages(
          code.id,
          { id: input.versionId, manifest: manifest.data },
          { codeId: code.id, person, permission: presentation.editor ? "editor" : "reader" },
          "editor",
        )
      : null;
  const base = {
    codeId: code.id,
    automations: manifest.success
      ? await describeCodeAutomations(manifest.data.entrypoints, owner, catalog, await coreSettings.get<string>("app.timezone"))
      : [],
    // Everything else the version may do, so the card never reads as harmless when it is not.
    ...(manifest.success
      ? {
          internet: manifest.data.internet ?? [],
          secrets: (manifest.data.secrets ?? []).map(({ name, origin }) => ({ name, origin })),
          database: manifest.data.database === true,
        }
      : {}),
    pages: pageLinks?.pages.length ? pageLinks : null,
    title: code.title,
    ownerKind: code.owner.kind,
    ...(code.owner.kind === "app" ? { appName: await previewAppName(code.owner.appId, catalog) } : {}),
    versionId: input.versionId,
    number: version.number,
    running: numbers?.running ?? null,
    latest: numbers?.latest ?? version.number,
    allowed,
    ...previewTests(version.evidence),
  };
  const place = await previewPlace(code, presentation.title, catalog);
  const page = await previewPage(code, catalog);
  if (code.activeVersionId === input.versionId) {
    const [activation] = await sql<{ activating_person: string | null; updated_at: Date }[]>`
      SELECT activating_person, updated_at FROM code.activations
      WHERE code_id=${code.id} AND version_id=${input.versionId}::uuid AND state='active' ORDER BY updated_at DESC LIMIT 1`;
    const by = activation?.activating_person ?? null;
    // Activator attribution is local directory data, not a target-manager lookup.
    const [activator] =
      by && by !== person.id && person.roles.includes("user")
        ? await sql<{ name: string }[]>`SELECT COALESCE(NULLIF(trim(display_name),''),
          NULLIF(trim(concat_ws(' ',given_name,sn)),''),uid) AS name FROM auth.users WHERE id=${by}::uuid`.catch(() => [])
        : [];
    const byName = activator?.name ?? null;
    return {
      ...base,
      activated: activation ? { at: activation.updated_at.toISOString(), byYou: by === person.id, byName } : null,
      readiness: { state: "ready" },
      place,
      page,
    };
  }
  // An older card in a chat asks no target again: nothing can be switched on from there.
  if (version.number < base.latest) return { ...base, activated: null, readiness: { state: "ready" }, place, page };
  const readiness = await codeVersionReadiness(code, input.versionId, sql, context);
  const targets = manifest.success ? await previewTargets(code, manifest.data, catalog) : undefined;
  const operationLabels = targets
    ? Object.fromEntries(
        Object.entries(
          await describeOperations(
            targets.flatMap((row) => row.operations),
            catalog,
          ),
        ).map(([operation, { title, app }]) => [operation, { title, app }] as const),
      )
    : undefined;
  return { ...base, activated: null, readiness, place, page, ...(targets ? { targets, operationLabels } : {}) };
}
/** The test result Core recorded at submission, as counts only; nothing when it recorded none. */
function previewTests(evidence: unknown): Pick<CodeActivationPreview, "tests"> {
  const parsed = CodeVersionEvidenceSchema.safeParse(evidence);
  if (!parsed.success) return {};
  const { state, passed, total } = parsed.data.tests;
  return { tests: { state, passed, total } };
}
/**
 * A resource Code's own place, named by its owner's reader under this person's own rights; the authorization's answer
 * when it already asked. A person who may not read the place, a failing reader or one slower than the budget leave it
 * unnamed, as a target is: type and ID, never an error. The title the Code account stores is never used here, because
 * it was read under someone else's rights.
 */
async function previewPlace(
  code: Code,
  ownerTitle: string | null,
  catalog: ReturnType<typeof catalogCache>,
): Promise<CodeActivationPreview["place"]> {
  if (code.owner.kind !== "resource" || ownerTitle === null) return null;
  const { ref } = code.owner;
  try {
    const target = await describeTarget(ref, { ref, title: ownerTitle }, catalog);
    return { title: ownerTitle, typeTitle: target.typeTitle, href: target.href };
  } catch {
    return null;
  }
}
/** The app name comes from its registry manifest. */
async function previewAppName(appId: string, catalog: ReturnType<typeof catalogCache>): Promise<string | null> {
  const app = await catalog(appId);
  return app?.ok ? (app.data?.appName ?? null) : null;
}
/** A resource Code's page from its owner app's registry manifest; the owner app itself is not asked. */
async function previewPage(code: Code, catalog: ReturnType<typeof catalogCache>): Promise<string | null> {
  if (code.owner.kind !== "resource") return null;
  const { ref } = code.owner;
  const app = await catalog(cloudResourceRefAppId(ref));
  const pattern = app?.ok ? app.data?.manifest.code?.pages?.[ref.type.slice(cloudResourceRefAppId(ref).length + 1)] : undefined;
  return pattern ? pattern.replace("{id}", encodeURIComponent(ref.id)) : null;
}
/**
 * The targets the Code page lists for switching on this version, through the same grouping and naming from registry
 * manifests: no target or owner app is asked. The owner row is marked as the Code's own place, unnamed.
 */
async function previewTargets(
  code: Code,
  waiting: CodeCheckedVersionManifest,
  catalog: ReturnType<typeof catalogCache>,
): Promise<NonNullable<CodeActivationPreview["targets"]>> {
  const [active] = code.activeVersionId
    ? await sql<{ manifest: unknown }[]>`SELECT manifest FROM code.versions WHERE id=${code.activeVersionId}::uuid AND code_id=${code.id}`
    : [];
  const activeManifest = active ? CodeCheckedVersionManifestSchema.safeParse(active.manifest) : null;
  const ownerRef = code.owner.kind === "resource" ? code.owner.ref : null;
  const owner = ownerRef ? { ref: ownerRef, title: "" } : { codeId: code.id };
  const running = activeManifest?.success ? activeManifest.data : null;
  const rows = await Promise.all(
    codeActivationRows(running, waiting, ownerRef).map(async (row) => ({
      target: await describeTarget(row.ref, owner, catalog),
      operations: row.operations,
      isNew: row.isNew,
    })),
  );
  const dynamic = codeDynamicOperations(running, waiting);
  return dynamic ? [...rows, { target: null, ...dynamic }] : rows;
}
const isRunning = (code: Code, expected: string) => code.state === "active" && code.activeVersionId === expected;
function requireRunning(code: Code, expected: string) {
  if (!isRunning(code, expected)) throw new CodeDataError("CONFLICT", "The running version changed. Review it again.");
}

/** Approve once, then start a durable replacement. The decision remains valid if starting the replacement fails. */
export async function approveAndUpdateCode(binding: CodeVersionBinding, replaceVersionId: string, context: CodeResourceContext) {
  const { person, codeId } = await requireActivation(binding.codeId, context);
  const code = await loadActivationCode(codeId, person);
  requirePersonalBrowser(code, context);
  if (!context.authority.credentialProof || context.authority.credentialProof.kind !== context.authority.credentialKind)
    throw new CodeDataError("FORBIDDEN", "Verified activation credentials required.");
  requireRunning(code, replaceVersionId);
  const receipt = await decideCodeVersion(binding, { outcome: "approved" }, context, true);
  try {
    await activateCodeVersion(
      { codeId, versionId: binding.versionId, activationId: crypto.randomUUID() },
      createCodeResourceContext(context),
      replaceVersionId,
    );
  } catch (error) {
    // The approval committed. Never present an activation refusal as a failed decision.
    if (!(error instanceof CodeVersionError || error instanceof CodeDataError)) throw error;
    return { submission: receipt, started: false };
  }
  return { submission: receipt, started: true };
}

/** Enqueue once after entry admission. The unique process identity fences duplicate requests. */
export async function activateCodeVersion(
  raw: z.input<typeof codeActivationContracts.activate.input>,
  context: CodeResourceContext,
  replaceVersionId?: string,
): Promise<CodeActivation> {
  const input = codeActivationContracts.activate.input.parse(raw);
  const { person, codeId } = await requireActivation(input.codeId, context);
  const proof = context.authority.credentialProof;
  if (!proof || proof.kind !== context.authority.credentialKind || proof.kind === "api_key")
    throw new CodeDataError("FORBIDDEN", "Activation needs verified credential revocation coordinates.");
  const authority = savedAuthoritySchema.parse({ userId: person.id, scopes: context.authority.scopes, proof, replaceVersionId });
  const result = await sql.begin(async (tx) => {
    const existing = await load(input.activationId, tx);
    if (existing) {
      if (existing.code_id !== input.codeId || existing.version_id !== input.versionId || existing.activating_person !== person.id)
        throw new CodeDataError("CONFLICT", "Activation identity belongs to another request.");
      await loadActivationCode(codeId, person, tx);
      return receipt(existing, context.locale);
    }
    await tx`SELECT singleton FROM code.policy WHERE singleton FOR SHARE`;
    const code = await loadActivationCode(codeId, person, tx, true);
    requirePersonalBrowser(code, context);
    if (replaceVersionId) requireRunning(code, replaceVersionId);
    await requireCodeVersionApproval(code, input.versionId, tx);
    const created = await tx`INSERT INTO code.activations(id,code_id,version_id,activating_person,authority,locale,cloud_admin)
      VALUES(${input.activationId}::uuid,${code.id},${input.versionId}::uuid,${person.id}::uuid,${JSON.stringify(authority)}::text::jsonb,
        ${context.locale ?? "en"},${person.roles.includes("admin") && canRepairAppAccess(context.authority)}) ON CONFLICT(id) DO NOTHING RETURNING id`;
    if (created.length)
      await audit.record(
        {
          action: "core.code.activation.started",
          outcome: "allowed",
          actor: codeAuditActor(context),
          target: { type: "code", id: code.id },
          requestId: input.activationId,
          metadata: { versionId: input.versionId },
        },
        tx,
      );
    const inserted = (await load(input.activationId, tx))!;
    if (inserted.code_id !== input.codeId || inserted.version_id !== input.versionId || inserted.activating_person !== person.id)
      throw new CodeDataError("CONFLICT", "Activation identity belongs to another request.");
    await tx`INSERT INTO code.activation_outbox(code_id,activation_id) VALUES(${code.id},${input.activationId}::uuid) ON CONFLICT DO NOTHING`;
    return receipt((await load(input.activationId, tx))!, context.locale);
  });
  return result;
}
/** Permission-aware process status for CLI and resource Code pages. */
export async function readCodeActivation(
  input: z.infer<typeof codeActivationContracts.read.input>,
  context: CodeResourceContext,
): Promise<CodeActivation> {
  await requireCodeView(input.codeId, context);
  const [row] = await sql<ActivationRow[]>`SELECT * FROM code.activations WHERE id=${input.activationId}::uuid AND code_id=${input.codeId}`;
  if (!row) throw new CodeDataError("NOT_FOUND", "Activation not found.");
  return receipt(row, context.locale);
}
async function state(id: string, value: CodeActivation["state"], failure: CodeActivationFailure | null = null) {
  await sql.begin(async (tx) => {
    // All activation transitions take Code before activation, including deadline refreshes.
    await tx`SELECT id FROM code.codes WHERE id=(SELECT code_id FROM code.activations WHERE id=${id}::uuid) FOR UPDATE`;
    await tx`UPDATE code.activations SET state=CASE WHEN cancel_requested THEN 'rolling_back' ELSE ${value} END,failure=CASE WHEN cancel_requested THEN failure ELSE ${failure === null ? null : JSON.stringify(failure)}::text::jsonb END,updated_at=now() WHERE id=${id}::uuid`;
  });
}
class ActivationRefused extends Error {
  constructor(readonly failure: CodeActivationFailure) {
    super(failure.code);
  }
}
function refuse(target: CodeActivationFailure["target"], code: string): never {
  // Stored in English for whoever reads the journal itself; every other reader gets `activationReason` in their language.
  throw new ActivationRefused({ target, code, reason: activationReason({ target, code, reason: code }, "en") });
}
/** An application that restarts leaves the registry for a moment. That says nothing about rights, unlike its removal. */
async function wasOwnerAppRemoved(code: Code): Promise<boolean> {
  if (code.owner.kind === "resource") return wasAppRemoved(cloudResourceRefAppId(code.owner.ref));
  if (code.owner.kind === "person" || (await getApp(code.owner.appId))) return false;
  return !(await sql`SELECT id FROM core.known_apps WHERE id=${code.owner.appId} AND hidden_at IS NULL`).length;
}
/** The first answer counts. Only a no of the application, or its removal, stops the activation; without an answer it waits. */
async function requireEventPlaces(code: Code, versionId: string): Promise<void> {
  try {
    await requireCodeEventAccess(code, versionId);
  } catch (error) {
    if (error instanceof CodeEventPlaceUnavailableError)
      for (const appId of new Set(error.places.map(cloudResourceRefAppId)))
        if (await wasAppRemoved(appId)) refuse(null, "event_app_removed");
    throw error;
  }
}
/** Whether this person may switch this Code on now. Outside a transaction the application of the owner is asked. */
async function requireActivator(row: ActivationRow, context: CodeResourceContext, db: SQL = sql): Promise<Code> {
  const code = await findCode(row.code_id, db);
  if (!code || code.state === "deleting") refuse(null, "code_unavailable");
  try {
    // Editing the Code is not enough when a resource or an application owns it.
    if (code.owner.kind !== "person" && !canRepairAppAccess(context.authority)) {
      const managed = await requireCodeOwner(code.id, context).catch(async (error: unknown) => {
        if (error instanceof CodeOwnerUnavailableError && (await wasOwnerAppRemoved(code))) refuse(null, "not_owner_manager");
        throw error;
      });
      if (!managed.ok) refuse(null, "not_owner_manager");
    }
    const { person } = await requireActivation(code.id, context);
    if (code.owner.kind === "person" && code.owner.userId !== person.id) refuse(null, "access_lost");
    requirePersonalBrowser(code, context);
  } catch (error) {
    if (error instanceof CodeDataError) refuse(null, "access_lost");
    throw error;
  }
  return code;
}
/** How long a switch may rely on what the application of the owner answered, counted from the moment the answer arrived. */
const OWNER_ANSWER_MAX_AGE_MS = 5_000;
/** `ownerAnsweredAt` is null when no application was asked: for Code of a person or an app, and for a Cloud administrator. */
async function checkpoint(
  row: ActivationRow,
  deps: CodeActivationDependencies,
): Promise<{ code: Code; context: CodeResourceContext; ownerAnsweredAt: number | null }> {
  if ((await load(row.id))?.cancel_requested) refuse(null, "cancelled");
  const restored = await deps.restoreAuthority(row);
  if (!restored) refuse(null, "authority_revoked");
  let ownerAnsweredAt: number | null = null;
  const context = createCodeResourceContext(restored, async (owner, reader) => {
    const answer = await deps.readOwner(owner, reader);
    ownerAnsweredAt = Date.now();
    return answer;
  });
  const code = await requireActivator(row, context);
  return { code, context, ownerAnsweredAt };
}
function requireExpectedVersion(code: Code, row: ActivationRow) {
  const { replaceVersionId } = savedAuthoritySchema.parse(row.authority);
  if (replaceVersionId && !isRunning(code, replaceVersionId)) refuse(null, "running_version_changed");
}
const mandateSubject = (code: Code) =>
  code.owner.kind === "person"
    ? { type: "user" as const, id: code.owner.userId }
    : { type: "service_account" as const, id: code.serviceAccountId! };
/** The mandate under which this version already ran, or null. One that is paused or has ended is never used again. */
async function priorMandate(code: Code, row: ActivationRow, db: SQL, lock = false) {
  const [prior] = await db<
    { id: string }[]
  >`SELECT id FROM auth.mandates WHERE owner_app_id IN ('core','runner') AND workload_type='code.version'
    AND workload_id=${row.version_id} AND state IN ('active','paused') AND confirmed_at IS NOT NULL ${lock ? db`FOR UPDATE` : db``}`;
  const mandate = prior ? await mandates.get(prior.id, { db }) : null;
  const subject = mandateSubject(code);
  if (
    mandate &&
    (mandate.state !== "active" ||
      (mandate.expiresAt !== null && Date.parse(mandate.expiresAt) <= Date.now()) ||
      mandate.subject.type !== subject.type ||
      mandate.subject.id !== subject.id)
  )
    refuse(null, "mandate_inactive");
  return mandate;
}
/** What Core knows right now without another application. The switch asks all of it again under its locks. */
async function requireSwitchable(row: ActivationRow): Promise<void> {
  await sql.begin(async (tx) => {
    await tx`SELECT singleton FROM code.policy WHERE singleton FOR SHARE`;
    const code = await findCode(row.code_id, tx);
    if (!code) refuse(null, "code_unavailable");
    requireExpectedVersion(code, row);
    await requireCodeVersionApproval(code, row.version_id, tx);
    await priorMandate(code, row, tx);
  });
}
/** Whether this ends the activation. Anything else makes it wait for its next attempt. */
const stops = (error: unknown): error is ActivationRefused | CodeDataError | CodeVersionError | z.ZodError =>
  error instanceof ActivationRefused ||
  (error instanceof CodeDataError && !(error instanceof CodeEventPlaceUnavailableError)) ||
  error instanceof CodeVersionError ||
  error instanceof z.ZodError;
/**
 * Asks once more inside the switch, which may have waited for a lock. The row of the person stays locked until the switch
 * commits, so locking or deleting them, or signing them out everywhere, comes either before it and stops it, or after it.
 * Signing out only the session that started the activation does not change that row, so it stops the switch only if it
 * comes before this check.
 */
async function requireActivatorInTransaction(row: ActivationRow, before: CodeResourceContext, deps: CodeActivationDependencies, tx: SQL) {
  const restored = await deps.restoreAuthority(row, tx);
  if (!restored) refuse(null, "authority_revoked");
  await requireActivator(row, codeContextInTransaction(restored, before, tx), tx);
}
/** A failed switch changes no grants or active version; retain its durable terminal receipt. */
async function rollback(row: ActivationRow): Promise<void> {
  const failure = storedFailure(row);
  await sql.begin(async (tx) => {
    await tx`SELECT id FROM code.codes WHERE id=${row.code_id} FOR UPDATE`;
    await tx`UPDATE code.activations SET state=CASE WHEN failure->>'code'='cancelled' THEN 'cancelled' ELSE 'failed' END,authority=NULL,updated_at=now() WHERE id=${row.id}::uuid`;
    await audit.record(
      {
        action: "core.code.activation.stopped",
        outcome: "allowed",
        actor: activatorOf(row.activating_person),
        target: { type: "code", id: row.code_id },
        requestId: row.id,
        metadata: {
          versionId: row.version_id,
          failure: failure && { target: failure.target, code: failure.code },
        },
      },
      tx,
    );
  });
}
/** Worker owns a session advisory lock across separately committed checkpoints; process death releases the lock, never the journal. */
export async function processCodeActivation(activationId: string, overrides?: Partial<CodeActivationDependencies>): Promise<void> {
  const deps = { ...defaults, ...overrides },
    row = await load(activationId);
  if (!row || terminal(row.state)) return;
  const lock = await sql.reserve();
  let acquired = false;
  try {
    const [held] = await lock<
      { acquired: boolean }[]
    >`SELECT pg_try_advisory_lock(hashtextextended(${lockKey(row.code_id)},0)) AS acquired`;
    if (!held?.acquired) throw new Error("activation_busy");
    acquired = true;
    const current = await load(activationId);
    if (!current || terminal(current.state)) return;
    if (current.state === "rolling_back") {
      await rollback(current);
      return;
    }
    try {
      const subscriber = await findCode(row.code_id);
      // Other applications answer here and may take long. Who activates is asked after that, right before the switch.
      const [places] = await Promise.allSettled([subscriber && requireEventPlaces(subscriber, row.version_id)]);
      const [stored] = await Promise.allSettled([requireSwitchable(current)]);
      const [activator] = await Promise.allSettled([checkpoint(current, deps)]);
      // What stops the activation counts before what only makes it wait. The person who activates counts first.
      const reasons = [activator, stored, places].flatMap((check) => (check.status === "rejected" ? [check.reason] : []));
      if (activator.status === "rejected" || reasons.length) throw reasons.find(stops) ?? reasons[0];
      const { code, context, ownerAnsweredAt } = activator.value;
      await sql.begin(async (tx) => {
        // Deleting a person locks them before their Code, so the switch does too.
        await tx`SELECT id FROM auth.users WHERE id=${current.activating_person}::uuid FOR SHARE`;
        await tx`SELECT singleton FROM code.policy WHERE singleton FOR SHARE`;
        await tx`SELECT id FROM code.codes WHERE id=${code.id} FOR UPDATE`;
        const locked = await findCode(code.id, tx);
        if (!locked || locked.state === "deleting") refuse(null, "code_unavailable");
        requireExpectedVersion(locked, current);
        await requireCodeVersionApproval(locked, row.version_id, tx);
        const [saved] = await tx<ActivationRow[]>`SELECT * FROM code.activations WHERE id=${row.id}::uuid FOR UPDATE`;
        if (!saved || saved.cancel_requested) refuse(null, "cancelled");
        await requireActivatorInTransaction(saved, context, deps, tx);
        let mandate = await priorMandate(code, row, tx, true);
        if (!mandate) {
          const created = await mandates.createPending(
            {
              authority: { kind: code.owner.kind === "person" ? "interactive" : "admin", userId: row.activating_person! },
              subject: mandateSubject(code),
              ownerAppId: "runner",
              workloadType: "code.version",
              workloadId: row.version_id,
              policy: null,
            },
            { db: tx },
          );
          if (!created.ok) throw new CodeDataError("CONFLICT", created.error.message);
          const confirmed = await mandates.confirm(
            {
              mandateId: created.data.id,
              expectedRevision: created.data.revision,
              authority: { kind: "workload", ownerAppId: "runner" },
            },
            { db: tx },
          );
          if (!confirmed.ok) throw new CodeDataError("CONFLICT", confirmed.error.message);
          mandate = confirmed.data;
        }
        // An unconfirmed legacy entry lasts for its current version only. Preserve its
        // policy and pause it in the switch transaction; new entries retain normal drain.
        const pausedLegacy =
          locked.activeVersionId && locked.activeVersionId !== row.version_id
            ? await tx<{ id: string }[]>`UPDATE auth.mandates SET state='paused',revision=revision+1,updated_at=now()
            WHERE owner_app_id IN ('core','runner') AND workload_type='code.version'
              AND workload_id=${locked.activeVersionId} AND policy IS NOT NULL AND state='active' RETURNING id`
            : [];
        await syncCodeEventSubscriptions(locked, row.version_id, tx, mandate);
        await recordCodeVersionBaseline(code.id, row.version_id, tx);
        await tx`UPDATE code.codes SET active_version_id=${row.version_id}::uuid,state='active',pause_reason=NULL,pause_rows='{}',pause_policy_revision=NULL WHERE id=${code.id}`;
        await tx`UPDATE code.activations SET state='active',failure=NULL,mandate_id=${mandate.id}::uuid,authority=NULL,updated_at=now() WHERE id=${row.id}::uuid`;
        await enqueueCodeReviewChat(row.version_id, "activation", tx);
        await tx`INSERT INTO code.activation_outbox(code_id,kind) VALUES(${code.id},'cleanup') ON CONFLICT DO NOTHING`;
        await audit.record(
          {
            action: "core.code.activated",
            outcome: "allowed",
            actor: codeAuditActor(context),
            target: { type: "code", id: code.id },
            requestId: row.id,
            metadata: {
              activationId: row.id,
              versionId: row.version_id,
              mandateId: mandate.id,
              cloudAdmin: saved.cloud_admin,
              pausedLegacyMandateIds: pausedLegacy.map((entry) => entry.id),
            },
          },
          tx,
        );
        // Runs the checks that are kept for the end of the transaction.
        await tx`SET CONSTRAINTS ALL IMMEDIATE`;
        // Stays the last step: every statement above may wait for a lock. The rollback takes all of them back, and the
        // activation waits for its next attempt, which asks everything again.
        if (ownerAnsweredAt !== null && Date.now() - ownerAnsweredAt > OWNER_ANSWER_MAX_AGE_MS)
          throw new Error("The switch waited too long after the owner application answered; the activation asks again");
      });
    } catch (error) {
      if (stops(error)) {
        const failure =
          error instanceof ActivationRefused
            ? error.failure
            : {
                target: error instanceof CodeEventPlaceError ? error.place : null,
                code: error instanceof z.ZodError ? "manifest_invalid" : error.code,
                reason: error instanceof z.ZodError ? "Invalid checker evidence." : error.message,
              };
        await state(row.id, "rolling_back", failure);
        await rollback((await load(row.id))!);
      } else {
        const waiting = { target: null, code: "activation_retry", reason: "" };
        await state(row.id, "waiting", { ...waiting, reason: activationReason(waiting, "en") });
        throw error;
      }
    }
  } finally {
    try {
      if (acquired) await lock`SELECT pg_advisory_unlock(hashtextextended(${lockKey(row.code_id)},0))`;
    } finally {
      lock.release();
    }
  }
}
/** Cancellation records intent immediately. The next checkpoint ends the attempt without requiring the old credential. */
export async function cancelCodeActivation(
  input: z.infer<typeof codeActivationContracts.cancel.input>,
  context: CodeResourceContext,
): Promise<CodeActivation> {
  const { activationId } = input;
  const { person, codeId } = await requireActivation(input.codeId, context);
  const result = await sql.begin(async (tx) => {
    await loadActivationCode(codeId, person, tx, true);
    const [row] = await tx<ActivationRow[]>`SELECT * FROM code.activations WHERE id=${activationId}::uuid AND code_id=${codeId} FOR UPDATE`;
    if (!row) throw new CodeDataError("NOT_FOUND", "Activation not found.");
    if (!terminal(row.state) && row.state !== "rolling_back") {
      await tx`UPDATE code.activations SET cancel_requested=TRUE,state='rolling_back',failure=${JSON.stringify({ target: null, code: "cancelled", reason: "Activation cancelled." })}::text::jsonb,updated_at=now() WHERE id=${row.id}::uuid`;
      if (!row.cancel_requested)
        await audit.record(
          {
            action: "core.code.activation.cancel_requested",
            outcome: "allowed",
            actor: codeAuditActor(context),
            target: { type: "code", id: row.code_id },
            requestId: row.id,
            metadata: { versionId: row.version_id },
          },
          tx,
        );
    }
    return receipt((await load(row.id, tx))!, context.locale);
  });
  return result;
}
