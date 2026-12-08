import type { Context } from "hono";
import { invokeCapabilityWithDataSchema } from "../../capabilities/server";
import { type CloudResourceRef, type CodeOwnerPages, codeOwnerPages } from "../../contracts";
import { getLocale } from "../../server";
import { CODE_ATTENTION_TIMEOUT_MS } from "./attention";

/**
 * One Core read per host request. Reuse its result for every navigation group. An unavailable read throws so the
 * host can offer recovery; an empty page list is an authoritative answer. The attention read's 800 ms budget also
 * bounds this optional navigation read. No route handler runs during discovery.
 */
export async function loadCodeOwnerPages(c: Context, owner: CloudResourceRef): Promise<CodeOwnerPages> {
  const signal = AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(CODE_ATTENTION_TIMEOUT_MS)]);
  signal.throwIfAborted();
  let onAbort: () => void = () => {};
  const expired = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    const result = await Promise.race([
      invokeCapabilityWithDataSchema(
        { appId: "core", capabilityId: "code.owner.pages", kind: "query", input: { owner } },
        codeOwnerPages.data,
        {
          cookie: c.req.header("cookie"),
          authorization: c.req.header("authorization"),
          locale: getLocale(c),
          requestId: c.req.header("x-request-id"),
          signal,
        },
      ),
      expired,
    ]);
    if (!result.ok) throw new Error(result.error.code);
    return result.data.data;
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}
