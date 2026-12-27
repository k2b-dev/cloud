import { z } from "zod";
import { ConfigurationSchema } from "../contracts";
import { validateConfiguration } from "./paths";

export const CONFIGURATION_KEY = "filesv2.configuration";
export const StoredConfigurationSchema = ConfigurationSchema.extend({ token: z.string().max(4096) });

export const defaultConfiguration = {
  activityRetentionDays: 365,
  url: "",
  token: "",
  cloud: {
    autoCreate: false,
    autoArchive: true,
    enabled: false,
    root: "cloud",
    prefix: "",
    homes: "users",
    groups: "groups",
    archive: "archive",
  },
  freeipa: { autoCreate: false, enabled: false, root: "freeipa", prefix: "", homes: "users", groups: "groups", archive: "archive" },
  collabora: { url: "", internalUrl: "", wopiOrigin: "", documentFormat: "odf" as const },
};

/** The stored text as a configuration, the defaults while nothing is stored. Throws when it is not one. */
export const parseStoredConfiguration = (value: string) => {
  const config = StoredConfigurationSchema.parse(value ? JSON.parse(value) : defaultConfiguration);
  validateConfiguration(config);
  return config;
};
