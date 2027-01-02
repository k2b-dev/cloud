import { spyOn } from "bun:test";
import * as cloud from "@k2b/cloud";
import { DEFAULT_ACCOUNT_CATEGORY_POLICY } from "@k2b/cloud/contracts";
import * as services from "@k2b/cloud/services";
import * as sharedWorkstation from "@k2b/cloud/services/session/shared-workstation";

/** What an installation offers, as far as the settings of an account depend on it. */
export type Installation = { freeIpa: boolean; requests: boolean; approval: boolean; mobileApp: boolean };

/** Answers what the search for a setting reads, and notes each read by its name. The caller restores the spies. */
export const mockInstallation = (installation: () => Installation, reads: string[] = []): Array<{ mockRestore(): void }> => {
  const read = <T>(name: string, value: T) => {
    reads.push(name);
    return Promise.resolve(value);
  };
  return [
    spyOn(services.coreSettings, "get").mockImplementation(((key: string) =>
      read(key, key === "freeipa.enable" ? installation().freeIpa : undefined)) as never),
    spyOn(services, "readAccountCategoryPolicy").mockImplementation(() => read("categories", DEFAULT_ACCOUNT_CATEGORY_POLICY)),
    spyOn(services.accountsAppService.accountRequest, "isEnabled").mockImplementation(() => read("requests", installation().requests)),
    spyOn(services.accountsAppService.accountRequest, "getPendingForUser").mockImplementation(() => read("pending", null)),
    spyOn(sharedWorkstation, "sharedWorkstationIdleSeconds").mockImplementation(() => read("idle", 600)),
    spyOn(services.appApproval, "config").mockImplementation(() =>
      read("approval", {
        issuer: "https://cloud.example.test",
        appOrigin: installation().approval ? "https://app.example.test" : "",
        enabled: installation().approval,
        adminPairing: false,
      }),
    ),
    spyOn(cloud, "listApps").mockImplementation((() =>
      read("apps", installation().mobileApp ? [{ id: "pwa", routes: ["/pwa"] }] : [])) as never),
  ];
};
