import { appRegistry, capabilityRegistry } from "@k2b/cloud";
import { AppAccessRuleSchema } from "@k2b/cloud/contracts/app-access";
import { PlatformPermissionSchema } from "@k2b/cloud/contracts/outgoing-mail";
import { z } from "zod";
import type { AcceptanceProviderSchema } from "../../../../../scripts/fixtures/code-acceptance-provider";

const MetaSchema = z.object({
  id: z.string(),
  name: z.string(),
  icon: z.string(),
  description: z.string(),
  routes: z.array(z.string()),
  access: AppAccessRuleSchema,
  platformPermissions: z.array(PlatformPermissionSchema).optional(),
});
/** Publish the synthetic provider before the production acceptance run. This fixture only writes registry entries. */
export async function publishProvider(
  rawMeta: unknown,
  provider: Pick<z.infer<typeof AcceptanceProviderSchema>, "manifest" | "publishManifest">,
  baseUrl: string,
) {
  const meta = MetaSchema.parse(rawMeta);
  if (provider.publishManifest) await provider.publishManifest();
  else await capabilityRegistry().upsert({ key: `capabilities/${meta.id}`, value: { appId: meta.id, manifest: provider.manifest } });
  await appRegistry().upsert({
    key: `apps/${meta.id}`,
    value: {
      ...meta,
      baseUrl,
      capabilities: { protocolVersion: provider.manifest.protocolVersion, manifestHash: provider.manifest.manifestHash },
    },
  });
}
