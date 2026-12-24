import { listCapabilities } from "../_internal/registry";
import { discoverableAppEntries } from "../services/app-discovery";
import { resolveAppIdentityPresentation } from "../shared/app-presentation";
import type { CapabilityCaller } from "./server-invoke";
import type { CapabilityCatalogApp } from "./types";

export type AppStatusProvider = {
  appId: string;
  appName: string;
  /** Local IDs of the provider's status operations. */
  role: NonNullable<CapabilityCatalogApp["manifest"]["appStatus"]>;
};

/**
 * The running apps that report the status of other apps, as far as this caller's authority may use them. It reads the
 * declared role from the live registry instead of walking the capability catalog: the answer stays a few hundred bytes
 * however many capabilities the installation has. Failure and cancellation throw.
 */
export const appStatusProviders = async (
  caller: Pick<CapabilityCaller, "authority" | "locale" | "signal">,
): Promise<AppStatusProvider[]> => {
  const declared = (await listCapabilities()).filter((entry) => entry.manifest.appStatus);
  const usable = await discoverableAppEntries(caller.authority ?? null, declared, undefined, { signal: caller.signal });
  return usable
    .flatMap((entry) => {
      const role = entry.manifest.appStatus;
      if (!role) return [];
      const app = { name: entry.appName, description: entry.appDescription, presentation: entry.appPresentation };
      return [{ appId: entry.appId, appName: caller.locale ? resolveAppIdentityPresentation(app, caller.locale).name : app.name, role }];
    })
    .sort((left, right) => left.appId.localeCompare(right.appId));
};
