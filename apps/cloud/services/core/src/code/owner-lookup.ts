import { getCapabilityCatalogApp, invokeCapabilityWithDataSchema } from "@k2b/cloud/capabilities/server";
import { codeOwnerLookup } from "@k2b/cloud/contracts";
import { type CodeContext, CodeDataError, CodeOwnerUnavailableError, codePerson } from "./access";
import type { CodeAuthoringInput } from "./authoring-contracts";
import { codeVersionMessages } from "./version-messages";

/** Keep public IDs literal when a person copies a candidate's command into a POSIX shell. */
const idCommand = (appId: string, id: string) => {
  const reference = `${appId}/${id}`;
  const argument = /^[a-zA-Z0-9_./-]+$/.test(reference) ? reference : `'${reference.replaceAll("'", `'\\''`)}'`;
  return `cld code init ${argument}`;
};

/** Resolve only through the owning app's declared provider under the original request authority. */
export async function resolveCodeOwner(input: CodeAuthoringInput<"ownerResolve">, context: CodeContext) {
  codePerson(context);
  const t = codeVersionMessages.resolve(context.locale ? [context.locale] : []).t;
  if (context.authority.credentialKind === "invocation")
    throw new CodeDataError("FORBIDDEN", "Use the top-level Code authoring transport.");
  const catalog = await getCapabilityCatalogApp(input.appId, context.locale, context.authority);
  if (!catalog.ok) {
    if (["FORBIDDEN", "NOT_FOUND", "APP_ACCESS_DENIED"].includes(catalog.error.code))
      throw new CodeDataError("NOT_FOUND", t.ownerLookupMissing);
    throw new CodeOwnerUnavailableError("Code owner catalog unavailable", catalog.error);
  }
  const manifest = catalog.data?.manifest;
  const lookup = manifest?.code?.ownerLookup;
  if (!manifest || !lookup) throw new CodeDataError("BAD_INPUT", t.ownerLookupUnsupported);
  const result = await invokeCapabilityWithDataSchema(
    { appId: input.appId, capabilityId: lookup, kind: "query", input: { reference: input.reference } },
    codeOwnerLookup.data,
    { authority: context.authority, locale: context.locale, signal: context.signal, requestId: context.requestId },
  );
  if (!result.ok) {
    if (["FORBIDDEN", "NOT_FOUND", "APP_ACCESS_DENIED"].includes(result.error.code))
      throw new CodeDataError("NOT_FOUND", t.ownerLookupMissing);
    throw new CodeOwnerUnavailableError(`Code owner lookup unavailable: ${result.error.code}`, result.error);
  }
  const { items, hasMore } = result.data.data;
  if (hasMore && !items.length) throw new CodeOwnerUnavailableError("Incomplete Code owner lookup without candidates");
  const seen = new Set<string>();
  for (const item of items) {
    const key = JSON.stringify(item.ref);
    if (!manifest.code?.owners.some((type) => item.ref.type === `${input.appId}.${type}`) || seen.has(key))
      throw new CodeOwnerUnavailableError("Invalid Code owner lookup answer");
    seen.add(key);
  }
  if (hasMore || items.length > 1)
    throw new CodeDataError(
      "BAD_INPUT",
      `${t.ownerLookupAmbiguous}\n${items.map((item) => `${JSON.stringify(item.title)} (${item.ref.type}, ${item.ref.id}): ${idCommand(input.appId, item.ref.id)}`).join("\n")}${hasMore ? `\n${t.ownerLookupMore}` : ""}`,
    );
  const match = items[0];
  if (!match) throw new CodeDataError("NOT_FOUND", t.ownerLookupMissing);
  return { version: 1 as const, owner: { kind: "resource" as const, ref: match.ref }, title: match.title };
}
