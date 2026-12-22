import { discussionsIssues } from "../contracts/discussions";
import { type CatalogDiscoveryOptions, discoverCatalogApps } from "./catalog-discovery";
import type { CapabilityCaller } from "./server-invoke";
import type { CapabilityCatalogApp } from "./types";

export type DiscussionProvider = {
  app: CapabilityCatalogApp;
  itemType: string;
  containerType: string;
  containers: string;
  activity?: string;
};

/** Request-local discovery. Failure, truncation, and cancellation throw; no partial success or retained authority. */
export const discussionProviders = (caller: CapabilityCaller, options: CatalogDiscoveryOptions): Promise<DiscussionProvider[]> =>
  discoverCatalogApps(caller, options, {
    key: "discussions",
    code: "DISCUSSION",
    name: "Discussion",
    pick: (app) => {
      const role = app.manifest.discussions;
      const model = app.manifest.resourceTypes?.find((model) => model.type === role?.item);
      if (!role || !model?.container || discussionsIssues(app.manifest).length) return null;
      return {
        app,
        itemType: `${app.appId}.${role.item}`,
        containerType: `${app.appId}.${model.container}`,
        containers: role.containers,
        ...(role.activity ? { activity: role.activity } : {}),
      };
    },
  });
