import { coreSettings } from "@k2b/cloud/services";
import { publicCloudOrigin } from "@k2b/cloud/shared";

/**
 * The origin people and calendar programs reach this Cloud at, such as "https://cloud.example.org", for every full
 * address Spaces hands out. A request cannot tell it: behind the gateway it carries the internal name of the
 * application. Empty while the setting is.
 */
export const publicOrigin = async (): Promise<string> => {
  const configured = (await coreSettings.get<string>("app.url")).trim();
  return configured ? publicCloudOrigin(configured) : "";
};
