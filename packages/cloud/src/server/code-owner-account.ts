import { createCapabilityDeadline } from "../_internal/capability-timeout";
import { type CapabilityCaller, invokeCapabilityWithDataSchema } from "../capabilities/server";
import { type CloudResourceRef, type CodeOwnerAccount, codeOwnerAccount } from "../contracts";
import { CODE_OWNER_LOOKUP_TIMEOUT_MS } from "../contracts/code-owner-account";

/** A root SSR, API or CLI request with the person's own transport credentials. */
export type CodeOwnerAccountContext = Pick<CapabilityCaller, "cookie" | "authorization" | "locale" | "requestId" | "signal" | "transport">;

/** One Core query under the original caller; only a live owner manager receives an identity.
 * Null means no account. Refusals, cancellation and outages reject, never masquerade as absent Code or missing grants.
 * The target service must separately authorize its viewer and resolve this subject's grants on the target.
 */
export async function readCodeOwnerAccount(owner: CloudResourceRef, context: CodeOwnerAccountContext): Promise<CodeOwnerAccount | null> {
  // A nested capability has only one child Query. Core must spend that hop on the owner's live reader itself.
  if (
    "query" in context ||
    "authority" in context ||
    "app" in context ||
    "mandate" in context ||
    "workload" in context ||
    !(context.cookie || context.authorization)
  )
    throw Object.assign(new Error("Code account lookup requires a root person request (SSR, API or CLI)."), {
      code: "FORBIDDEN",
      status: 403,
    });
  const deadline = createCapabilityDeadline(CODE_OWNER_LOOKUP_TIMEOUT_MS, context.signal ?? new AbortController().signal);
  try {
    const result = await deadline.wait(() =>
      invokeCapabilityWithDataSchema(
        { appId: "core", capabilityId: "code.owner.account", kind: "query", input: { owner } },
        codeOwnerAccount.data,
        { ...context, signal: deadline.signal },
      ),
    );
    if (!result.ok) throw Object.assign(new Error(result.error.message), { code: result.error.code, status: result.error.status });
    const { account } = result.data.data;
    return account && { ...account, display: { ...account.display, serviceAccountOwner: "code" } };
  } finally {
    deadline.clear();
  }
}
