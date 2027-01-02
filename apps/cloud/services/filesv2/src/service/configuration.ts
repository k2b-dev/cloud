import { sql } from "@k2b/cloud";
import { audit, logger, SettingUnreadableError, settings } from "@k2b/cloud/services";
import { invalidateSettingsCache } from "@k2b/cloud/services/settings";
import type { TransactionSQL } from "bun";
import { app } from "../config";
import type { ConfigurationInput, StoredConfiguration, VersionRetention } from "../contracts";
import { requestHomeReconciliation } from "../maintenance-schedule";
import type { UserFilesCall } from "./activity";
import { FilesError } from "./errors";
import { actingPerson } from "./machine-access";
import { validateConfiguration } from "./paths";
import { CONFIGURATION_KEY, defaultConfiguration, parseStoredConfiguration, StoredConfigurationSchema } from "./stored-configuration";
import { checkVersionNumbers, lockVersionChange, saveVersionNumbers, VERSIONS_KEY } from "./version-numbers";

const key = CONFIGURATION_KEY;
const describeVersions = ({ last, days, weeks, months }: VersionRetention) =>
  `last ${last}, days ${days}, weeks ${weeks}, months ${months}`;
async function recordAudit(
  tx: TransactionSQL,
  call: UserFilesCall,
  action: "update" | "reset",
  versions: Awaited<ReturnType<typeof saveVersionNumbers>>,
) {
  const actor = actingPerson(call.actor);
  await audit.record(
    {
      action: `filesv2.configuration.${action}`,
      outcome: "allowed",
      actor: { userId: actor?.id },
      target: { type: key, id: key },
      requestId: call.requestId,
      ...(versions
        ? {
            reason: `Versions per file: ${versions.from ? describeVersions(versions.from) : "not readable"} → ${describeVersions(versions.to)}`,
          }
        : {}),
      metadata: {
        via: call.via,
        calling_app: call.callingApp,
        origin: call.origin,
        invocation_id: call.invocationId,
        ...(versions ? { versions } : {}),
      },
    },
    tx,
  );
}
export async function readConfiguration(): Promise<StoredConfiguration & { token: string }> {
  const { value, stored } = await app.settings.read("filesv2.configuration");
  if (stored === "unreadable") return { ...defaultConfiguration, tokenConfigured: false, unreadable: true };
  try {
    const config = parseStoredConfiguration(value);
    return { ...config, tokenConfigured: Boolean(config.token), unreadable: false };
  } catch {
    throw new FilesError("invalid_configuration", 503);
  }
}
export async function writeConfiguration(input: ConfigurationInput, call: UserFilesCall): Promise<void> {
  let token = input.token;
  if (!token) {
    const current = await readConfiguration();
    if (current.unreadable) throw new FilesError("configuration_unreadable", 409);
    token = current.token;
  }
  const next = StoredConfigurationSchema.parse({ ...input, token });
  validateConfiguration(next);
  if (input.versions) checkVersionNumbers(input.versions);
  let changed: readonly string[];
  try {
    changed = await sql.begin(async (tx) => {
      const versions = input.versions ? await saveVersionNumbers(tx, input.versions, input.versionsBefore) : null;
      await settings.set(key, JSON.stringify(next), tx, input.token ? { replaceUnreadable: true } : undefined);
      await recordAudit(tx, call, "update", versions);
      return versions ? [key, VERSIONS_KEY] : [key];
    });
  } catch (error) {
    if (error instanceof SettingUnreadableError) throw new FilesError("configuration_unreadable", 409);
    throw error;
  }
  await invalidateSettingsCache(changed);
  await requestHomeReconciliation().catch((error) => {
    logger("filesv2:maintenance").warn("Home reconciliation request failed; periodic reconciliation will retry", { error });
  });
}
export async function resetConfiguration(call: UserFilesCall): Promise<void> {
  const changed = await sql.begin(async (tx) => {
    await lockVersionChange(tx);
    await settings.remove(key, tx);
    // Without the configuration, so the history names the old numbers also when only the configuration was unreadable.
    const versions = await saveVersionNumbers(tx, null);
    await recordAudit(tx, call, "reset", versions);
    return versions ? [key, VERSIONS_KEY] : [key];
  });
  await invalidateSettingsCache(changed);
  await requestHomeReconciliation().catch((error) => {
    logger("filesv2:maintenance").warn("Home reconciliation request failed; periodic reconciliation will retry", { error });
  });
}
