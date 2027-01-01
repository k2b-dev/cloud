import { chatMessages } from "../messages";
import { ChatRequestError } from "./chat-store";

const catalogs = [chatMessages.resolve(["en"]).t, chatMessages.resolve(["de"]).t];
type Said = {
  [Key in keyof (typeof catalogs)[number]]: (typeof catalogs)[number][Key] extends string ? Key : never;
}[keyof (typeof catalogs)[number]];

/**
 * Whether the server refused a request for this reason. It names the reason of a refused entry only in its sentence,
 * without a code of its own, so the sentence is compared with the catalog the server took it from.
 */
export const says = (error: unknown, key: Said) =>
  error instanceof ChatRequestError && catalogs.some((catalog) => catalog[key] === error.message);

export type ChannelField = "name" | "purpose" | "audience";

/** The field of a channel that a refused request is about, if it is about one. */
export const refusedField = (error: unknown): ChannelField | undefined => {
  if (says(error, "channelNameRequired")) return "name";
  if (says(error, "channelPurposeRequired")) return "purpose";
  const audience =
    says(error, "groupUnavailable") ||
    says(error, "fullAccountGroups") ||
    says(error, "authenticatedDiscoveryDisabled") ||
    (error instanceof ChatRequestError && (error.code === "DISCOVERY_CHANGED" || error.code === "THREADS_UNAVAILABLE"));
  return audience ? "audience" : undefined;
};
