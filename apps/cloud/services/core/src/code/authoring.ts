import { sql } from "@k2b/cloud";
import { getCapabilityCatalogApp, invokeCapabilityWithDataSchema } from "@k2b/cloud/capabilities/server";
import type { CodeCheckRequest, CodeCheckResult } from "@k2b/cloud/code";
import {
  CloudResourceReaderViewSchema,
  CodeCheckedVersionManifestSchema,
  capabilityActionPolicy,
  resolveCapabilityResourceReader,
} from "@k2b/cloud/contracts";
import { type Authorized, authorizedId } from "@k2b/cloud/server";
import { logger } from "@k2b/cloud/services";
import { z } from "zod";
import { type CodeContext, CodeDataError, codePerson } from "./access";
import { activateCodeVersion } from "./activation";
import { createCodeCheckRequest } from "./authoring-check";
import {
  CODE_PROJECT_TSCONFIG,
  type CodeAuthoringCommand,
  type CodeAuthoringData,
  type CodeAuthoringInput,
  type CodeAuthoringPermission,
  codeInitialFiles,
} from "./authoring-contracts";
import { firstChatOfCode } from "./chat-binding";
import { type Code, codeQueryContracts } from "./contracts";
import { readCodeDetails } from "./database";
import { simulateCodeEvent } from "./event-preview";
import { listCodeRunsWithEvents } from "./events";
import { resolveCodeOwner } from "./owner-lookup";
import { type CodeResourceContext, codeEdit, requireCodeEdit } from "./permissions";
import { effectiveCodePolicy, previewCodePolicy, readCodePolicy, updateCodePolicy } from "./policy";
import { type CodePolicyRow, codeOperationPolicyRow, isCodeAiOperation } from "./policy-contracts";
import { publicRouteReadRefusals } from "./public-route-reads";
import { readCodeReview, waitCodeReview } from "./review";
import { cancelCodeReviewRevision } from "./review-chat";
import { createRunnerCodeCheckHost, createRunnerCodeTestingHost } from "./runner-jobs";
import { startCodeRun } from "./scheduling";
import { checkCodeSecretBinding, currentCodeSecretBindings, deleteCodeSecret, listCodeSecrets, setCodeSecret } from "./secrets";
import { requireCodeSourcePermission } from "./source-access";
import { codeSourceHash, createCode, listCodes, readCode, readCodeRun, readCodeVersion } from "./store";
import { simulateCode, testCode } from "./testing";
import {
  codeVersionReadiness,
  diffCodeVersion,
  listCodeVersions,
  requestCodeVersionApprovalAgain,
  setCodePaused,
  submitCodeVersion,
  withdrawCodeVersion,
} from "./versions";

/** Read every chunk of one immutable version through the existing permission-aware reader. */
async function versionText(
  codeId: string,
  versionId: string,
  content: { kind: "source"; path: string } | { kind: "manifest" },
  context: CodeResourceContext,
) {
  let text = "",
    offset = 0;
  do {
    context.signal?.throwIfAborted();
    const page = await readCodeVersion({ codeId, versionId, content, offset, length: 16_384 }, context);
    if (!page.content) throw new CodeDataError("NOT_FOUND", "Code version content not found.");
    text += page.content.text;
    if (page.content.nextOffset === null) return text;
    offset = page.content.nextOffset;
  } while (true);
}
async function pull(authorization: Authorized<typeof codeEdit, "read">, context: CodeResourceContext): Promise<CodeAuthoringData<"pull">> {
  const codeId = authorizedId(authorization, codeEdit, "read");
  const { code } = await readCode(codeId, context);
  const latest = (await listCodeVersions({ codeId, limit: 1 }, context)).items[0];
  const files: Record<string, string> = {};
  let entry = "code.ts";
  if (latest) {
    for (const path of latest.version.files) files[path] = await versionText(codeId, latest.version.id, { kind: "source", path }, context);
    if (latest.version.manifestAvailable) {
      const manifest: unknown = JSON.parse(await versionText(codeId, latest.version.id, { kind: "manifest" }, context));
      const parsed = z.object({ entry: z.string() }).safeParse(manifest);
      if (parsed.success) entry = parsed.data.entry;
    }
  }
  return {
    version: 1,
    config: { version: 1, codeId, title: code.title, owner: code.owner, entry, baseVersionId: latest?.version.id ?? null },
    files,
  };
}
/** The version is saved by now, so a failed read leaves this field out and never fails the submission. */
async function runningVersionNumber(codeId: string, context: CodeResourceContext) {
  try {
    const { code } = await readCode(codeId, context);
    if (!code.activeVersionId) return null;
    return (await readCodeVersion({ codeId, versionId: code.activeVersionId, offset: 0, length: 1 }, context)).version.number;
  } catch {
    return undefined;
  }
}
/** A saved submission stays successful if its follow-up read fails; ask to check the live card in that case. */
async function submissionNextStep(
  codeId: string,
  versionId: string,
  context: CodeResourceContext,
): Promise<NonNullable<CodeAuthoringData<"submit">["nextStep"]>> {
  try {
    const { code } = await readCode(codeId, context);
    const readiness = await codeVersionReadiness(code, versionId, sql, context);
    if (readiness.state === "approval_pending") return { next: "admin_approval", who: readiness.selfApproval ? "you" : "cloud_admin" };
    if (readiness.state === "refused") return { next: "revise", who: "code_editor" };
    return { next: "switch_on", who: code.owner.kind === "person" ? "personal_owner" : "owner_manager" };
  } catch {
    return { next: "check_status", who: "code_editor" };
  }
}
/** Classifications and display names come from current catalog/reader authority, never author-supplied titles. */
async function describeCheck(
  request: CodeCheckRequest,
  result: CodeCheckResult,
  code: Code,
  context: CodeContext,
  presentation = true,
): Promise<CodeAuthoringData<"check">> {
  if (!result.ok) return { version: 1, result, manifest: null, permissions: [] };
  const policyRows = new Set<CodePolicyRow>();
  if (result.manifest.ai && !result.permissions.some((permission) => isCodeAiOperation(permission.operation))) policyRows.add("ai");
  if (result.manifest.entrypoints.some((entry) => entry.route?.public)) policyRows.add("public_routes");
  if (result.manifest.entrypoints.some((entry) => entry.route?.scripts)) policyRows.add("page_scripts");
  if (result.manifest.entrypoints.some((entry) => entry.route?.audience === "owner-data")) policyRows.add("owner_data");
  if (result.manifest.internet?.length) policyRows.add("internet");
  const permissions: CodeAuthoringPermission[] = [];
  const catalogs = new Map<string, Awaited<ReturnType<typeof getCapabilityCatalogApp>>>();
  const targets = new Map<string, { title: string | null; typeTitle: string | null }>();
  for (const permission of result.permissions) {
    const appId = permission.operation.split(".")[0]!;
    if (!catalogs.has(appId)) catalogs.set(appId, await getCapabilityCatalogApp(appId, context.locale, context.authority));
    const catalog = catalogs.get(appId)!;
    if (!catalog.ok || !catalog.data) throw new CodeDataError("CONFLICT", "Code operation catalog unavailable. Retry check.");
    const manifest = catalog.data.manifest;
    const localId = permission.operation.slice(appId.length + 1);
    const query = manifest.queries.some((operation) => operation.localId === localId);
    policyRows.add(codeOperationPolicyRow(permission.operation, query ? "query" : "action", capabilityActionPolicy(manifest, localId)));
    if (!presentation) continue;
    let title: string | null = null,
      typeTitle: string | null = null;
    if (permission.target) {
      const key = JSON.stringify(permission.target);
      if (!targets.has(key)) {
        const target = permission.target;
        const targetAppId = target.type.split(".")[0]!;
        if (!catalogs.has(targetAppId))
          catalogs.set(targetAppId, await getCapabilityCatalogApp(targetAppId, context.locale, context.authority));
        const targetCatalog = catalogs.get(targetAppId)!;
        const targetManifest = targetCatalog.ok ? targetCatalog.data?.manifest : null;
        const reader =
          target.id === null || !targetManifest
            ? null
            : resolveCapabilityResourceReader(targetManifest, { type: target.type, id: target.id });
        const resource =
          reader && target.id !== null
            ? await invokeCapabilityWithDataSchema(
                { appId: targetAppId, capabilityId: reader.localId, kind: "query", input: { id: target.id } },
                z.object({ view: CloudResourceReaderViewSchema }),
                { authority: context.authority, locale: context.locale, signal: context.signal },
              )
            : null;
        targets.set(key, {
          title: resource?.ok ? resource.data.data.view.title : null,
          typeTitle: targetManifest?.types.find((type) => `${targetAppId}.${type.localId}` === target.type)?.title ?? null,
        });
      }
      ({ title, typeTitle } = targets.get(key)!);
    }
    const own =
      code.owner.kind === "resource" && permission.target?.type === code.owner.ref.type && permission.target.id === code.owner.ref.id;
    permissions.push({
      ...permission,
      title,
      typeTitle,
      own,
    });
  }
  // G1: a public route calls Queries only with owner-data, and never those of an app with `code.publicRoutes: false`.
  const refusals = publicRouteReadRefusals(
    result.manifest,
    result.permissions,
    new Map([...catalogs].map(([appId, catalog]) => [appId, catalog.ok ? catalog.data?.manifest : null])),
    context.locale,
  );
  if (refusals.length) return { version: 1, result: { ok: false, diagnostics: refusals }, manifest: null, permissions: [] };
  return { version: 1, result, manifest: { ...result.manifest, entry: request.entry, policyRows: [...policyRows].sort() }, permissions };
}
async function check(input: CodeAuthoringInput<"check">, context: CodeResourceContext, presentation = true) {
  const request = await createCodeCheckRequest(input.codeId, input.files, input.entry ?? "code.ts", context);
  const { code } = await readCode(input.codeId, context);
  if (code.activeVersionId) {
    const [active] = await sql<
      { manifest: unknown }[]
    >`SELECT manifest FROM code.versions WHERE id=${code.activeVersionId}::uuid AND code_id=${code.id}`;
    const manifest = CodeCheckedVersionManifestSchema.safeParse(active?.manifest);
    if (manifest.success) request.existingPermissions = manifest.data.permissions;
  }
  const result = await createRunnerCodeCheckHost(context).check(request, context.signal);
  return describeCheck(request, result, code, context, presentation);
}
/** Shared CLI/chat service. Calls the same owning services as capabilities and never executes source in Core. */
export const codeAuthoringServices = {
  ownerResolve: resolveCodeOwner,
  review: readCodeReview,
  reviewStop: cancelCodeReviewRevision,
  reviewRequestAgain: requestCodeVersionApprovalAgain,
  reviewWait: waitCodeReview,
  withdraw: withdrawCodeVersion,
  async init(input: CodeAuthoringInput<"init">, context: CodeContext): Promise<CodeAuthoringData<"init">> {
    const user = codePerson(context, true);
    const origin = context.submissionOrigin;
    const owner = input.owner ?? { kind: "person", userId: user.id };
    const inChat = origin?.kind === "ai_chat" && owner.kind === "person";
    const code = await createCode(
      { title: input.title, owner, chatConversationId: inChat ? await firstChatOfCode(origin.conversationId, user.id) : undefined },
      context,
    );
    const { entry, files } = codeInitialFiles(code.owner);
    return {
      version: 1,
      config: { version: 1, codeId: code.id, title: code.title, owner: code.owner, entry, baseVersionId: null },
      files,
    };
  },
  async pull(input: CodeAuthoringInput<"pull">, context: CodeResourceContext) {
    return pull(await requireCodeSourcePermission(input.codeId, context), context);
  },
  async pullAll(input: CodeAuthoringInput<"pullAll">, context: CodeResourceContext): Promise<CodeAuthoringData<"pullAll">> {
    if (!codePerson(context).roles.includes("admin")) throw new CodeDataError("FORBIDDEN", "Cloud administration required for pull --all.");
    // One resource Code per page bounds source material; other owner kinds are excluded in the store.
    const page = await listCodes({ ownerKind: "resource", cursor: input.cursor, limit: 1 }, context);
    const items = [];
    for (const code of page.items) {
      if (code.owner.kind !== "resource") continue;
      // Unfiltered lists intentionally skip live owner providers. Resolve editorship at the source boundary.
      try {
        items.push(await codeAuthoringServices.pull({ codeId: code.id }, context));
      } catch (error) {
        if (error instanceof CodeDataError && error.code === "NOT_FOUND") continue;
        throw error;
      }
    }
    return { version: 1, items, nextCursor: page.nextCursor };
  },
  async status(input: CodeAuthoringInput<"status">, context: CodeResourceContext): Promise<CodeAuthoringData<"status">> {
    const { code, permission } = await readCode(input.config.codeId, context);
    const latest = (await listCodeVersions({ codeId: code.id, limit: 1 }, context)).items[0] ?? null;
    const base =
      input.config.baseVersionId === null
        ? null
        : (
            await readCodeVersion(
              {
                codeId: code.id,
                versionId: input.config.baseVersionId,
                offset: 0,
                length: 1,
              },
              context,
            )
          ).version;
    return {
      version: 1,
      items: [
        {
          code,
          permission,
          baseVersionId: input.config.baseVersionId,
          baseCurrent: (latest?.version.id ?? null) === input.config.baseVersionId,
          modified: base ? base.sourceHash !== codeSourceHash(input.files, input.config.entry) : Object.keys(input.files).length > 0,
          latest,
        },
      ],
    };
  },
  async show(input: CodeAuthoringInput<"show">, context: CodeResourceContext): Promise<CodeAuthoringData<"show">> {
    return { version: 1, ...(await readCodeDetails(input.codeId, context)) };
  },
  async runs(input: CodeAuthoringInput<"runs">, context: CodeResourceContext): Promise<CodeAuthoringData<"runs">> {
    return { version: 1, ...(await listCodeRunsWithEvents(input, context)) };
  },
  async runRead(input: CodeAuthoringInput<"runRead">, context: CodeResourceContext): Promise<CodeAuthoringData<"runRead">> {
    return { version: 1, ...codeQueryContracts.runRead.data.parse(await readCodeRun(input, context)) };
  },
  async pause(input: CodeAuthoringInput<"pause">, context: CodeResourceContext): Promise<CodeAuthoringData<"pause">> {
    return { version: 1, ...(await setCodePaused(input.codeId, true, context)) };
  },
  async resume(input: CodeAuthoringInput<"resume">, context: CodeResourceContext): Promise<CodeAuthoringData<"resume">> {
    return { version: 1, ...(await setCodePaused(input.codeId, false, context)) };
  },
  async policyRead(_input: CodeAuthoringInput<"policyRead">, context: CodeContext): Promise<CodeAuthoringData<"policyRead">> {
    return { version: 1, ...(await readCodePolicy(context)) };
  },
  async policyEffective(input: CodeAuthoringInput<"policyEffective">, context: CodeContext): Promise<CodeAuthoringData<"policyEffective">> {
    return { version: 1, ...(await effectiveCodePolicy(input, context)) };
  },
  async policyPreview(input: CodeAuthoringInput<"policyPreview">, context: CodeContext): Promise<CodeAuthoringData<"policyPreview">> {
    return { version: 1, ...(await previewCodePolicy(input, context)) };
  },
  async policyUpdate(input: CodeAuthoringInput<"policyUpdate">, context: CodeContext): Promise<CodeAuthoringData<"policyUpdate">> {
    return { version: 1, ...(await updateCodePolicy(input, context)) };
  },
  async secretSet(input: CodeAuthoringInput<"secretSet">, context: CodeResourceContext): Promise<CodeAuthoringData<"secretSet">> {
    return { version: 1, ...(await setCodeSecret(input, context)) };
  },
  async secretList(input: CodeAuthoringInput<"secretList">, context: CodeResourceContext): Promise<CodeAuthoringData<"secretList">> {
    return { version: 1, ...(await listCodeSecrets(input, context)) };
  },
  async secretDelete(input: CodeAuthoringInput<"secretDelete">, context: CodeResourceContext): Promise<CodeAuthoringData<"secretDelete">> {
    return { version: 1, ...(await deleteCodeSecret(input, context)) };
  },
  async secretCheck(input: CodeAuthoringInput<"secretCheck">, context: CodeResourceContext): Promise<CodeAuthoringData<"secretCheck">> {
    return { version: 1, ...(await checkCodeSecretBinding(input, context)) };
  },
  async sdk(input: CodeAuthoringInput<"sdk">, context: CodeResourceContext): Promise<CodeAuthoringData<"sdk">> {
    const { sdk } = await createCodeCheckRequest(input.codeId, {}, "code.ts", context);
    return {
      version: 1,
      files: {
        "sdk/sdk.d.ts": sdk.declarations,
        "sdk/sdk.js": sdk.runtime,
        "sdk/manifest.json": JSON.stringify(sdk.manifest, null, 2) + "\n",
        "tsconfig.json": JSON.stringify(CODE_PROJECT_TSCONFIG, null, 2) + "\n",
      },
    };
  },
  check,
  async test(input: CodeAuthoringInput<"test">, context: CodeResourceContext) {
    const code = await createCodeCheckRequest(input.codeId, input.files, input.entry ?? "code.ts", context);
    return testCode({ code, tests: input.tests, trace: input.trace }, await createRunnerCodeTestingHost(context), context.signal);
  },
  simulateEvent: simulateCodeEvent,
  async simulate(input: CodeAuthoringInput<"simulate">, context: CodeResourceContext) {
    const code = await createCodeCheckRequest(input.codeId, input.files, input.entry ?? "code.ts", context);
    return simulateCode({ code, fixture: input.fixture, trace: input.trace }, await createRunnerCodeTestingHost(context), context.signal);
  },
  async push(input: CodeAuthoringInput<"push">, context: CodeResourceContext): Promise<CodeAuthoringData<"push">> {
    const checked = await check(input, context, false);
    if (!checked.result.ok || !checked.manifest) {
      logger("core:code-authoring").warn("Code check failed before submission", {
        codeId: input.codeId,
        codes: checked.result.ok ? ["code_manifest_missing"] : checked.result.diagnostics.map(({ code }) => code),
      });
      throw new CodeDataError("BAD_INPUT", "Code check failed. Run check to see diagnostics.");
    }
    // The checker reads source and cannot see destinations; the host selects them, and approval reviews them.
    const secrets = await currentCodeSecretBindings(input.codeId);
    const submission = await submitCodeVersion(
      {
        codeId: input.codeId,
        sourceFiles: input.files,
        bundle: checked.result.bundle,
        manifest: secrets.length
          ? { ...checked.manifest, secrets, policyRows: [...new Set([...checked.manifest.policyRows, "internet" as const])].sort() }
          : checked.manifest,
        baseVersionId: input.baseVersionId,
        tests: input.tests,
        summary: input.summary,
      },
      context,
    );
    return {
      version: 1,
      submission,
      runningVersion: await runningVersionNumber(input.codeId, context),
      nextStep: await submissionNextStep(input.codeId, submission.version.id, context),
    };
  },
  async submit(input: CodeAuthoringInput<"submit">, context: CodeResourceContext): Promise<CodeAuthoringData<"submit">> {
    return codeAuthoringServices.push(input, context);
  },
  async resubmit(input: CodeAuthoringInput<"resubmit">, context: CodeResourceContext): Promise<CodeAuthoringData<"resubmit">> {
    const latest = await pull(await requireCodeEdit(input.codeId, context), context);
    if (latest.config.baseVersionId !== input.baseVersionId)
      throw new CodeDataError("CONFLICT", "A newer Code version exists. Read the current state before submitting again.");
    return codeAuthoringServices.push(
      { codeId: input.codeId, entry: latest.config.entry, files: latest.files, baseVersionId: input.baseVersionId },
      context,
    );
  },
  async diff(input: CodeAuthoringInput<"diff">, context: CodeResourceContext): Promise<CodeAuthoringData<"diff">> {
    return { version: 1, diff: await diffCodeVersion(input, context) };
  },
  async activate(input: CodeAuthoringInput<"activate">, context: CodeResourceContext): Promise<CodeAuthoringData<"activate">> {
    return { version: 1, activation: await activateCodeVersion(input, context) };
  },
  async run(input: CodeAuthoringInput<"run">, context: CodeResourceContext): Promise<CodeAuthoringData<"run">> {
    return { version: 1, run: await startCodeRun(input, context) };
  },
} satisfies {
  [K in CodeAuthoringCommand]: (input: CodeAuthoringInput<K>, context: CodeResourceContext) => Promise<CodeAuthoringData<K>>;
};
