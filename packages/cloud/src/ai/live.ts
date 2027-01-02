import { z } from "zod";
import { CodeRunEventSchema } from "../code/live-events";
import { type IdentityAccessSubject, subscribeIdentityAccessChanged } from "../events/app-access";
import { defineLive, type LiveViewer } from "../events/live";
import { logger } from "../services/logging";
import { mayUseSharedAgent, sharedAgentsOf } from "./agents/chat-access";
import { AGENT_LIVE_KEY } from "./agents/live-migrate";
import { AiDraftChangedSchema, AiInvalidationSchema, AiRecordingsChangedSchema } from "./live-events";
import { MESSAGE_DRAFT_LIVE_KEY } from "./message-drafts-migrate";

/**
 * Live updates of a user's AI data. Core publishes and serves them at
 * `/api/ai/live`; the AI's database triggers write them in the transaction of
 * every change, keyed `u:<user ID>`, or `ai.agent:<agent ID>` for a chat that
 * several people share. Other applications, such as Assistant,
 * read `cursor()` before their snapshot. Core adds its Code run channel to
 * this same definition and socket; Code's own transactions publish by Code ID.
 */
export const aiLive = defineLive({
  appId: "core",
  event: z.union([AiInvalidationSchema, AiDraftChangedSchema, AiRecordingsChangedSchema, CodeRunEventSchema]),
});

/** The user an AI request acts for: the user, or the user a credential is delegated by. */
const ownerOf = (viewer: LiveViewer): string | null => (viewer.accessSubject.type === "user" ? viewer.accessSubject.userId : null);

/** The person who sits at this session. A program with the same rights has none. */
const personOf = (viewer: LiveViewer): string | null => (viewer.inPerson ? ownerOf(viewer) : null);

/**
 * `draft` tells the person's own sessions, in the browser and in the app, that their text or a recording of
 * theirs in a chat changed. Nothing that acts in their name may subscribe to it.
 *
 * `user` follows the viewer's own AI data: conversations, their files and tasks. It also follows the shared agents that the
 * viewer may use, because everybody who may use such an agent sees its chats. A private chat is never told to its agent, only
 * to its one person.
 */
export const aiLiveChannels = {
  draft: {
    eventOnly: true as const,
    scope: z.object({}).strict(),
    keys: async (_scope: unknown, viewer: LiveViewer) => {
      const person = personOf(viewer);
      return person ? [`${MESSAGE_DRAFT_LIVE_KEY}${person}`] : null;
    },
    authorize: async (key: string, viewers: readonly LiveViewer[]) =>
      new Set(viewers.filter((viewer) => `${MESSAGE_DRAFT_LIVE_KEY}${personOf(viewer)}` === key).map((viewer) => viewer.id)),
  },
  user: {
    eventOnly: true as const,
    // The database publishes such an access update when somebody gets or loses an agent, see `./agents/live-migrate`.
    collection: { accessPrefix: AGENT_LIVE_KEY },
    scope: z.object({}).strict(),
    keys: async (_scope: unknown, viewer: LiveViewer) => {
      const owner = ownerOf(viewer);
      const agents = (await sharedAgentsOf(viewer.accessSubject)).map((id) => `${AGENT_LIVE_KEY}${id}`);
      return owner ? [`u:${owner}`, ...agents] : agents;
    },
    authorize: async (key: string, viewers: readonly LiveViewer[]) => {
      const may = key.startsWith(AGENT_LIVE_KEY)
        ? await mayUseSharedAgent(
            key.slice(AGENT_LIVE_KEY.length),
            viewers.map((viewer) => viewer.accessSubject),
          )
        : viewers.map((viewer) => `u:${ownerOf(viewer)}` === key);
      return new Set(viewers.filter((_, position) => may[position]).map((viewer) => viewer.id));
    },
  },
};

/** Shared Core followers carry revocation hints; no per-conversation topic or database polling. */
export const subscribeAiConversationAccess = (input: {
  conversationId: string;
  after: string;
  subject: IdentityAccessSubject;
  changed: () => void;
  failed: () => void;
}): (() => void) => {
  const abort = new AbortController();
  const stopIdentity = subscribeIdentityAccessChanged(input.changed, input.subject);
  void (async () => {
    try {
      for await (const event of aiLive.accessChanges({ after: input.after, signal: abort.signal })) {
        if (event.key === `ai.conversation:${input.conversationId}`) input.changed();
      }
      if (!abort.signal.aborted) input.failed();
    } catch (error) {
      if (abort.signal.aborted) return;
      logger("ai:stream").warn("Conversation access follower failed", {
        error,
      });
      input.failed();
    }
  })();
  return () => {
    abort.abort();
    stopIdentity();
  };
};
