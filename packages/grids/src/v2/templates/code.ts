import { invokeCapabilityWithDataSchema } from "@k2b/cloud/capabilities/server";
import { CodeProjectSourceSchema, codeOwnerProjectInstall } from "@k2b/cloud/contracts";
import { getLocale } from "@k2b/cloud/server";
import { logger } from "@k2b/cloud/services";
import type { Context } from "hono";
import { type BaseCaller, basePermission } from "../access";
import { openBase } from "../bases";

/** Only managers receive source or install it. Imported source is untrusted and goes through Core's real checker. */
export async function readTemplateCode(baseId: string, caller: BaseCaller) {
  if ((await basePermission(baseId, caller)) !== "admin") return null;
  const opened = await openBase(baseId, caller, "admin");
  if (!opened.ok) return null;
  const [row] = await opened.data.store.query("SELECT value FROM grids_meta WHERE key='template_code'");
  if (typeof row?.value !== "string") return null;
  try {
    const parsed = CodeProjectSourceSchema.safeParse(JSON.parse(row.value));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Called after publication. A failed install keeps the base and its portable source for a visible retry. */
export async function installTemplateCode(c: Context, baseId: string, title: string, signal = c.req.raw.signal) {
  signal.throwIfAborted();
  const source = await readTemplateCode(baseId, { actor: c.get("actor"), accessSubject: c.get("accessSubject") });
  if (!source) return false;
  signal.throwIfAborted();
  const result = await invokeCapabilityWithDataSchema(
    {
      appId: "core",
      capabilityId: "code.owner.project.install",
      kind: "action",
      input: { ...source, owner: { type: "grids.v2_base", id: baseId }, title },
    },
    codeOwnerProjectInstall.data,
    {
      cookie: c.req.header("cookie"),
      authorization: c.req.header("authorization"),
      signal,
      locale: getLocale(c),
      requestId: c.req.header("x-request-id"),
    },
  );
  if (!result.ok)
    logger("grids:template-code").warn("Template Code was not saved", { baseId, code: result.error.code, message: result.error.message });
  return result.ok;
}
