import { listCapabilityCatalog } from "@k2b/cloud/capabilities/server";
import { CODE_CHECK_LIMITS, type CodeCheckDiagnostic, type CodeCheckRequest, type CodeSdkOptions, generateCodeSdk } from "@k2b/cloud/code";
import type { CapabilityManifest, CodeCheckedVersionManifest } from "@k2b/cloud/contracts";
import { requirePermission } from "@k2b/cloud/server";
import { approvalArgsDigest } from "@k2b/cloud/services/approvals";
import { CodeDataError } from "./access";
import type { CodeResourceContext } from "./permissions";
import { isCodeAiOperation } from "./policy-contracts";
import { createRunnerCodeCheckHost } from "./runner-jobs";
import { codeAuthor, readCode } from "./store";

/** The live catalog under this caller's authority and the SDK mode of this Code; editor rights required. */
export async function loadCodeSdkCatalog(
  codeId: string,
  context: CodeResourceContext,
): Promise<{ manifests: CapabilityManifest[]; options: CodeSdkOptions }> {
  codeAuthor(context);
  if (!requirePermission(context.permissions, "code", "write").ok) throw new CodeDataError("NOT_FOUND", "Code not found.");
  const { code } = await readCode(codeId, context);
  const manifests: CapabilityManifest[] = [];
  let cursor: string | undefined;
  let bytes = 0;
  do {
    context.signal?.throwIfAborted();
    const page = await listCapabilityCatalog({ authority: context.authority, locale: context.locale, cursor, limit: 25 });
    if (!page.ok) throw new CodeDataError("CONFLICT", "The Code capability catalog is unavailable. Retry the check.");
    bytes += Buffer.byteLength(JSON.stringify(page.data));
    if (bytes > CODE_CHECK_LIMITS.requestBytes) throw new CodeDataError("BAD_INPUT", "Code SDK exceeds the checker request budget.");
    manifests.push(...page.data.apps.map((app) => app.manifest));
    cursor = page.data.page.hasMore ? page.data.page.nextCursor : undefined;
  } while (cursor);
  return {
    manifests,
    options:
      code.owner.kind === "person"
        ? { mode: "personal" }
        : {
            mode: "resource",
            owner: code.owner.kind === "resource" ? { kind: "resource", ref: code.owner.ref } : { kind: "app", appId: code.owner.appId },
          },
  };
}
/** Build authoritative checker input for CLI/chat and C8 from the live catalog under this caller's authority.
 * Author-supplied SDK code, compiler paths and budget overrides never enter this request. */
export async function createCodeCheckRequest(
  codeId: string,
  files: Record<string, string>,
  entry: string,
  context: CodeResourceContext,
): Promise<CodeCheckRequest> {
  const { manifests, options } = await loadCodeSdkCatalog(codeId, context);
  const sdk = generateCodeSdk(manifests, options);
  return {
    files,
    entry,
    locale: context.locale,
    sdk,
    aiOperations: sdk.manifest.operations
      .filter((operation) => isCodeAiOperation(operation.capability))
      .map((operation) => operation.capability),
    limits: CODE_CHECK_LIMITS,
  };
}
/** The server check is binding: submitted source, bundle and static evidence must match the runner's fresh result. */
export async function verifyCodeSubmission(
  input: { codeId: string; sourceFiles: Record<string, string>; bundle: string; manifest: CodeCheckedVersionManifest },
  context: CodeResourceContext,
): Promise<CodeCheckDiagnostic[]> {
  const request = await createCodeCheckRequest(input.codeId, input.sourceFiles, input.manifest.entry, context);
  const checked = await createRunnerCodeCheckHost(context).check(request, context.signal);
  if (!checked.ok) throw new CodeDataError("BAD_INPUT", "The authoritative server check failed. Run check again.");
  // Only source-derived evidence is compared; the host selects secret bindings, and validateCodeSecretBindings checks those.
  const { entry: _entry, policyRows: _policyRows, secrets: _secrets, ...evidence } = input.manifest;
  if (input.bundle !== checked.bundle || approvalArgsDigest(evidence) !== approvalArgsDigest(checked.manifest))
    throw new CodeDataError("CONFLICT", "The server check differs from the submitted bundle or manifest. Refresh the SDK and check again.");
  return checked.warnings ?? [];
}
