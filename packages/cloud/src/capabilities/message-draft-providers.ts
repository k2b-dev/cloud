import { messageDraftsIssues } from "../contracts/message-drafts";
import { type CatalogDiscoveryOptions, discoverCatalogApps } from "./catalog-discovery";
import type { CapabilityCaller } from "./server-invoke";
import type { CapabilityCatalogApp } from "./types";

export type MessageDraftProvider = {
  app: CapabilityCatalogApp;
  /** Local ID of the provider's senders Query. */
  senders: string;
  /** Local ID of the provider's create Action. */
  create: string;
};

/** The apps that offer `messageDrafts` to this caller, discovered per request like discussion providers. */
export const messageDraftProviders = (caller: CapabilityCaller, options: CatalogDiscoveryOptions): Promise<MessageDraftProvider[]> =>
  discoverCatalogApps(caller, options, {
    key: "messageDrafts",
    code: "MESSAGE_DRAFT",
    name: "Message draft",
    pick: (app) => {
      const role = app.manifest.messageDrafts;
      return role && messageDraftsIssues(app.manifest).length === 0 ? { app, senders: role.senders, create: role.create } : null;
    },
  });
