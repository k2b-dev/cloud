import type { Context } from "hono";
import { invokeCapabilityWithDataSchema } from "../../capabilities/server";
import { type CloudResourceRef, type CodeOwnerPages, codeOwnerPages } from "../../contracts";
import { getLocale } from "../../server";

/**
 * One Core read per host request. Reuse its result for every navigation group. An unavailable read throws so the
 * host can offer recovery; an empty page list is an authoritative answer. No route handler runs during discovery.
 */
export async function loadCodeOwnerPages(c: Context, owner: CloudResourceRef): Promise<CodeOwnerPages> {
  const result = await invokeCapabilityWithDataSchema(
    { appId: "core", capabilityId: "code.owner.pages", kind: "query", input: { owner } },
    codeOwnerPages.data,
    {
      cookie: c.req.header("cookie"),
      authorization: c.req.header("authorization"),
      locale: getLocale(c),
      requestId: c.req.header("x-request-id"),
      signal: c.req.raw.signal,
    },
  );
  if (!result.ok) throw new Error(result.error.code);
  return result.data.data;
}
