import { chatMessages } from "../../messages";
import { ChatRequestError } from "../chat-store";
import type { newChatMessages } from "./new-chat-messages";

export type NewChatKind = "chat" | "channel";
type Words = ReturnType<typeof newChatMessages.resolve>["t"];

/** What the server refused: at the field it is about, and beside the buttons what to do next. */
export type Refusal = {
  people?: string;
  audience?: string;
  name?: string;
  about?: string;
  words?: string;
  signedOut?: boolean;
  /** Who can find a channel is no longer what this dialog loaded. */
  stale?: boolean;
};

const catalogs = [chatMessages.resolve(["en"]).t, chatMessages.resolve(["de"]).t];
type Said = {
  [Key in keyof (typeof catalogs)[number]]: (typeof catalogs)[number][Key] extends string ? Key : never;
}[keyof (typeof catalogs)[number]];

/**
 * The words for a failed "New chat". The server names the reason of a refused entry only in its sentence, without a
 * code of its own, so the sentence is compared with the catalog the server took it from.
 */
export const refusalOf = (error: unknown, kind: NewChatKind, words: Words): Refusal => {
  if (!(error instanceof ChatRequestError)) return { words: words.uncertain({ kind }) };
  if (error.status === 503) return { words: words.unavailable({ kind }) };
  // the server never said what became of the request
  if (error.status < 400 || error.status >= 500) return { words: words.uncertain({ kind }) };
  const says = (key: Said) => catalogs.some((catalog) => catalog[key] === error.message);
  const channel = kind === "channel";
  if (error.status === 400) {
    if (says("memberUnavailable")) return { people: words.memberGone, words: words.takeOutAccount };
    if (says("guestCoMembers")) return { people: words.memberUnknown, words: words.takeOutPerson };
    if (says("fullAccountGroups"))
      return channel
        ? { audience: words.audienceGuest, words: words.askFullAccount }
        : { people: words.noGroups, words: words.takeOutGroups };
    if (says("groupUnavailable"))
      return { ...(channel ? { audience: words.audienceGone } : { people: words.groupGone }), words: words.takeOutGroup({ kind }) };
    if (says("groupTooLarge")) return { people: words.groupTooLarge, words: words.useChannel };
    if (says("participantLimit")) return { people: words.tooMany, words: words.fewerMembers };
    if (says("authenticatedDiscoveryDisabled")) return { audience: words.everyoneOff, words: words.chooseGroups, stale: true };
    if (says("channelNameRequired")) return { name: words.nameMissing, words: words.fillIn({ kind }) };
    if (says("channelPurposeRequired")) return { about: words.aboutMissing, words: words.fillIn({ kind }) };
    if (says("personalAccountRequired")) return { words: words.personalAccount };
  }
  if (error.status === 401) return { words: words.signedOut, signedOut: true };
  if (error.status === 403) return { words: words.forbidden({ kind }) };
  if (error.status === 404) return { words: words.gone({ kind }) };
  if (error.status === 409) return { words: words.otherDetails({ kind }) };
  if (error.status === 429) return { words: error.code === "RATE_LIMITED" && says("rateLimited") ? words.hourLimit : words.tooFast };
  return { words: words.refused({ kind }) };
};
