import type { RequestActor } from "../server";
import { isAppSessionActor, userFromActor } from "../server/actor";

/**
 * Whether `writer` may add text to a turn or queued message that runs as `stored`. Text added there runs with the
 * stored actor's authority, so it has to be the same person: others who may use the chat send a message of their own.
 * The writer must not be weaker either: a mobile app session may only write into turns started in the app. Other
 * callers, such as `cld`, keep their access.
 */
export const mayWriteIntoAiTurn = (writer: RequestActor, stored: RequestActor | undefined): boolean => {
  const person = userFromActor(stored)?.id;
  return (!person || person === userFromActor(writer)?.id) && (!isAppSessionActor(writer) || isAppSessionActor(stored));
};

/** The `403` message when {@link mayWriteIntoAiTurn} refuses. */
export const AI_TURN_WRITE_FORBIDDEN =
  "This belongs to another person, or it was started outside the Cloud app. Continue it where it was started.";
