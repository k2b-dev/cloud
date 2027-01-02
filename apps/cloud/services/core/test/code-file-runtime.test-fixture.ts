import { appRegistry, capabilityRegistry } from "@k2b/cloud";
import {
  type CapabilityDefinitions,
  type CapabilityExecutionContext,
  CapabilityFileMetadataSchema,
  type CapabilityStream,
} from "@k2b/cloud/contracts";
import { AppAccessRuleSchema } from "@k2b/cloud/contracts/app-access";
import { PlatformPermissionSchema } from "@k2b/cloud/contracts/outgoing-mail";
import { CLOUD_INVOCATION_PROTOCOL_VERSION } from "@k2b/cloud/services/identity";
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
      invocationVersion: CLOUD_INVOCATION_PROTOCOL_VERSION,
      capabilities: { protocolVersion: provider.manifest.protocolVersion, manifestHash: provider.manifest.manifestHash },
    },
  });
}

/** Fictional app that imports files unattended. It keeps the size and the hash of each file, never its content. */
export function importsApp() {
  const imported: { name: string; bytes: number; sha256: string }[] = [];
  const definitions = {
    protocolVersion: 3 as const,
    actions: {
      import: {
        title: "Import file",
        description: "Import a file.",
        input: z.strictObject({ file: CapabilityFileMetadataSchema }),
        data: z.strictObject({ imported: z.boolean() }),
        destructive: false,
        openWorld: false,
        idempotency: "required" as const,
        policy: { silent: "shared" as const },
        review: () => ({
          ok: true as const,
          data: {
            locale: "en",
            sentence: { action: "Import file", running: "Importing file", done: "Imported file", confirm: "Import", decline: "Cancel" },
            slots: {},
            scope: "import",
          },
        }),
        run: (input: { file: z.infer<typeof CapabilityFileMetadataSchema> }, context: CapabilityExecutionContext) => ({
          ok: true as const,
          data: {
            data: { imported: false },
            stream: {
              ...input.file,
              id: context.idempotencyKey ?? "",
              direction: "write" as const,
              expiresAt: new Date(Date.now() + 60_000).toISOString(),
            },
          },
        }),
        stream: {
          direction: "write" as const,
          maxBytes: 100 * 1024 * 1024,
          write: async (stream: CapabilityStream, body: ReadableStream<Uint8Array>) => {
            const hash = new Bun.CryptoHasher("sha256");
            let bytes = 0;
            for await (const chunk of body) {
              hash.update(chunk);
              bytes += chunk.byteLength;
            }
            imported.push({ name: stream.name ?? "", bytes, sha256: hash.digest("hex") });
            return { data: { imported: true } };
          },
          status: async () => ({ state: "open" as const }),
          abort: async () => {},
        },
      },
    },
  } satisfies CapabilityDefinitions;
  return { imported, definitions };
}
