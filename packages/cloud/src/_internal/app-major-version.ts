import { CAPABILITY_FRAMEWORK_ERROR_CODES, CAPABILITY_PROTOCOL_VERSION } from "../contracts/capability-calls";
import type { AppRegistryEntry } from "../contracts/registry";
import { CLOUD_INVOCATION_PROTOCOL_VERSION } from "../services/identity/constants";
import { capabilityMessages } from "../shared/capability-messages";

type RunningApp = Pick<AppRegistryEntry, "capabilities" | "invocationVersion">;

/**
 * Whether a running application was built with another major version of Cloud than this process. Core offers nothing of
 * such an application, passes no call to it and accepts none from it. Its own pages stay reachable.
 */
export const hasOtherMajorVersion = (app: RunningApp): boolean =>
  app.invocationVersion !== CLOUD_INVOCATION_PROTOCOL_VERSION ||
  (app.capabilities !== undefined && app.capabilities.protocolVersion !== CAPABILITY_PROTOCOL_VERSION);

/**
 * The first of `appIds` that runs with another major version, or `null`. Read it from the live registry for every call:
 * the application counts again as soon as its new version has registered. An application that does not run says nothing.
 */
export const findOtherMajorVersion = async (
  appIds: readonly (string | undefined)[],
  lookup: (appId: string) => Promise<RunningApp | null>,
): Promise<string | null> => {
  for (const appId of new Set(appIds)) {
    if (!appId || appId === "core") continue;
    const app = await lookup(appId);
    if (app && hasOtherMajorVersion(app)) return appId;
  }
  return null;
};

/** The one answer for a call to or from such an application. Send it with `503`: the call works again after the update. */
export const appUpdateRequiredBody = (appId: string, locale?: string) => ({
  code: CAPABILITY_FRAMEWORK_ERROR_CODES.appUpdateRequired,
  message: capabilityMessages(locale).appUpdateRequired({ appId }),
});
