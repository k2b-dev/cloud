import { join } from "node:path";
import { compileCapabilities } from "../../packages/cloud/src/_internal/capabilities";
import type { CapabilityDefinitions, CapabilityManifest } from "../../packages/cloud/src/contracts/capabilities";
import { packageIds } from "../workspace";
import { declarationOf } from "./capability-presentation";
import type { Rule } from "./rule";

/** Reviewed input fields that do not select a provider-owned resource to mutate.
 * Keep the exception field-specific and unavailable to resource Code; new ID fields still fail.
 * Chat creation separately accepts its optional, read-only Project context in personal Code.
 * See /en/docs/platform/capabilities#name-the-resource-an-operation-acts-on.
 */
const reviewedInputIds: Record<string, readonly string[]> = {
  "core.code.owner.project.install": ["owner.id"], // Shared owner contract names a foreign provider's resource; Core authorizes its live reader.
  "core.code.policy.update": ["definition.rules[].groupId"], // Installation policy content, not a group mutation.
  "gateway-ops.app-status.forget": ["appId"], // Shared app-status role addresses another application.
  "spaces.calendar-invitation.response.commit": ["mailboxId", "messageId", "draftId"], // Foreign Mail correlation; linked event is resolved and authorized.
  "chat.discussion.post": ["ref.id"], // The discussion item Type belongs to its foreign provider.
  "mail.message-draft.create": ["account.id", "identity.id"], // Shared message-drafts contract; review requires write access to the mailbox.
};

/** ID-like inputs require a target unless a reviewed domain field is explicitly exempt. */
export const capabilityTargetGaps = (manifest: CapabilityManifest): string[] => {
  // Shared `$defs` entries hide no fields: a local `$ref` is followed once per path.
  const idPaths = (schema: unknown, prefix: string, root: unknown, refs: ReadonlySet<string>): string[] => {
    if (!schema || typeof schema !== "object" || Array.isArray(schema)) return [];
    return Object.entries(schema).flatMap(([key, value]) => {
      if (key === "$ref" && typeof value === "string" && value.startsWith("#") && !refs.has(value)) {
        const target = value
          .slice(2)
          .split("/")
          .filter(Boolean)
          .reduce<unknown>((node, part) => (node && typeof node === "object" ? (node as Record<string, unknown>)[part] : undefined), root);
        return idPaths(target, prefix, root, new Set([...refs, value]));
      }
      if (key === "items") return idPaths(value, `${prefix}[]`, root, refs);
      if (["anyOf", "oneOf", "allOf"].includes(key) && Array.isArray(value))
        return value.flatMap((part) => idPaths(part, prefix, root, refs));
      if (key !== "properties" || !value || typeof value !== "object" || Array.isArray(value)) return [];
      return Object.entries(value).flatMap(([name, field]) => {
        const path = prefix ? `${prefix}.${name}` : name;
        return /^(id|ids)$|(?:Id|Ids|_id|_ids)$/.test(name) ? [path] : idPaths(field, path, root, refs);
      });
    });
  };
  // Account-source sign-in checks take the shared input of Core's account binding; only Core calls them.
  const signInChecks = new Set(Object.values(manifest.accountSource?.signIn ?? {}));
  return manifest.actions
    .filter((action) => action.target === undefined)
    .flatMap((action) => {
      const operation = `${manifest.appId}.${action.localId}`;
      const exempt =
        operation === "core.ai.chat.create"
          ? ["project.id"]
          : signInChecks.has(action.localId)
            ? ["externalId"]
            : action.code === false
              ? (reviewedInputIds[operation] ?? [])
              : [];
      const fields = [...new Set(idPaths(action.inputSchema, "", action.inputSchema, new Set()))].filter(
        (field) => !exempt.includes(field),
      );
      return fields.length ? [`${manifest.appId}.${action.localId}: ${fields.join(", ")}`] : [];
    });
};

/** Missing targets fail the repository gate; there is no report-only migration mode. */
export const rule: Rule = {
  name: "capability-targets",
  description: "Require targets on Actions with resource ID inputs",
  run: async ({ workspaceRoot }) => {
    const findings = [];
    for (const appId of packageIds(workspaceRoot)) {
      const declaration = declarationOf(join(workspaceRoot, "packages", appId, "src"));
      if (!declaration) continue;
      if (declaration instanceof Error) throw declaration;
      const loaded: Record<string, CapabilityDefinitions | undefined> = await import(declaration.file);
      const definitions = loaded[declaration.exportName];
      if (!definitions) throw new Error(`${declaration.exportName} is not exported`);
      for (const gap of capabilityTargetGaps(compileCapabilities(appId, definitions).manifest))
        findings.push({ file: declaration.file, message: `Action needs a target: ${gap}` });
    }
    return findings;
  },
};
