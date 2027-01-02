import type { RequestActor } from "../server";
import { isAppSessionActor, userFromActor } from "../server/actor";
import { AI_LOCAL_TOOL_NAMES } from "./local-tool-contracts";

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

/** A tool that runs on the computer of a person, in `cld` or in an editor. */
export const isLocalStep = (toolName: string): boolean =>
  toolName === "local_bash" || AI_LOCAL_TOOL_NAMES.some((name) => name === toolName);

/**
 * Whether a waiting tool call is a step on the computer of somebody else. Such a step is offered only to the person whose message
 * asked for it, because the client that finds it runs it there. Others who may use the chat see that it runs.
 */
export const isLocalStepOfOthers = (toolName: string, userId: string | null | undefined, stored: RequestActor | undefined): boolean => {
  const person = userFromActor(stored)?.id;
  return isLocalStep(toolName) && person !== undefined && person !== userId;
};

/** The `403` message when {@link mayWriteIntoAiTurn} refuses. */
export const AI_TURN_WRITE_FORBIDDEN =
  "This belongs to another person, or it was started outside the Cloud app. Continue it where it was started.";
