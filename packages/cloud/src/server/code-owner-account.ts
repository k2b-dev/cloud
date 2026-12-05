import { createCapabilityDeadline } from "../_internal/capability-timeout";
import { type CapabilityCaller, invokeCapabilityWithDataSchema } from "../capabilities/server";
import { type CapabilityExecutionContext, type CloudResourceRef, type CodeOwnerAccount, codeOwnerAccount } from "../contracts";
import { CODE_OWNER_LOOKUP_TIMEOUT_MS } from "../contracts/code-owner-account";

export type CodeOwnerAccountContext = CapabilityCaller & Pick<CapabilityExecutionContext, "query">;

/** One Core query under the original caller; only a live owner manager receives an identity.
 * Null means no account. Refusals, cancellation and outages reject, never masquerade as absent Code or missing grants.
 * The target service must separately authorize its viewer and resolve this subject's grants on the target.
 */
export async function readCodeOwnerAccount(owner: CloudResourceRef, context: CodeOwnerAccountContext): Promise<CodeOwnerAccount | null> {
  const deadline = createCapabilityDeadline(CODE_OWNER_LOOKUP_TIMEOUT_MS, context.signal ?? new AbortController().signal);
  try {
    const result = await deadline.wait(() =>
      context.query
        ? context.query(
            { appId: "core", capabilityId: "code.owner.account", input: { owner }, signal: deadline.signal },
            codeOwnerAccount.data,
          )
        : invokeCapabilityWithDataSchema(
            { appId: "core", capabilityId: "code.owner.account", kind: "query", input: { owner } },
            codeOwnerAccount.data,
            { ...context, signal: deadline.signal },
          ),
    );
    if (!result.ok) throw Object.assign(new Error(result.error.message), { code: result.error.code, status: result.error.status });
    return result.data.data.account;
  } finally {
    deadline.clear();
  }
}
