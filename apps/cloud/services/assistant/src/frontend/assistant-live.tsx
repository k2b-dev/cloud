import {
  AI_INVALIDATION_DOMAINS,
  AiDraftChangedSchema,
  type AiInvalidation,
  type AiInvalidationDomain,
  AiInvalidationSchema,
  AiRecordingsChangedSchema,
} from "@k2b/cloud/ai/live-events";
import { type LiveSubscription, live, liveConnection } from "@k2b/cloud/browser/live";
import { createContext, type JSX, onMount, useContext } from "solid-js";

/** `recordings` comes on the channel that only the person themselves hears, see `followMessageDrafts`. */
type AssistantLiveDomain = AiInvalidationDomain | "recordings";

export type AssistantLiveInvalidation = {
  domains: ReadonlySet<AssistantLiveDomain>;
  codeIds?: ReadonlySet<string> | null;
  /** `null`: every conversation. */
  conversationIds: ReadonlySet<string> | null;
};

type Invalidator = {
  matches: (invalidation: AssistantLiveInvalidation) => boolean;
  invalidate: (invalidation: AssistantLiveInvalidation) => Promise<void>;
};

const ofEvent = (event: AiInvalidation): AssistantLiveInvalidation => ({
  domains: new Set(event.domains),
  codeIds: event.codeId ? new Set([event.codeId]) : null,
  conversationIds: event.conversationId ? new Set([event.conversationId]) : null,
});

const everything: AssistantLiveInvalidation = { domains: new Set([...AI_INVALIDATION_DOMAINS, "recordings"]), conversationIds: null };

/**
 * The Assistant views that reload when AI data changes. The live subscription
 * hands it each batch of updates and moves its cursor once the returned promise
 * resolves; a rejection makes it try again.
 */
export const createAssistantLiveHub = () => {
  const invalidators = new Set<Invalidator>();
  /** Reloads every view that one of the invalidations matches, each view once. */
  const run = async (invalidations: readonly AssistantLiveInvalidation[]) => {
    const reloads: Promise<void>[] = [];
    for (const invalidator of invalidators) {
      const matches = invalidations.filter((invalidation) => invalidator.matches(invalidation));
      if (matches.length) {
        const union = (key: "conversationIds" | "codeIds") =>
          matches.some((match) => !match[key]) ? null : new Set(matches.flatMap((match) => [...(match[key] ?? [])]));
        reloads.push(
          invalidator.invalidate({
            domains: new Set(matches.flatMap((match) => [...match.domains])),
            conversationIds: union("conversationIds"),
            codeIds: union("codeIds"),
          }),
        );
      }
    }
    await Promise.all(reloads);
  };
  return {
    register: (invalidator: Invalidator) => {
      invalidators.add(invalidator);
      return () => invalidators.delete(invalidator);
    },
    /** Reloads the views that a batch of updates changed. */
    apply: (events: readonly AiInvalidation[]) => run(events.map(ofEvent)),
    /** Reloads the views of the person's recordings in these chats, or in every chat. */
    recordingsChanged: (conversationIds: ReadonlySet<string> | null) => run([{ domains: new Set(["recordings"]), conversationIds }]),
    /** Reloads every view: updates were missed. */
    resync: () => run([everything]),
  };
};

export type AssistantLiveHub = ReturnType<typeof createAssistantLiveHub>;

/**
 * Follows the user's AI live updates on Core's socket from the page's cursor;
 * the hub reloads what changed. `failing` reports a reload that failed and is
 * tried again, and its success. `stopped`: the session ended, or reloading kept
 * failing, so live updates stopped.
 */
export const followAssistantLive = (
  hub: AssistantLiveHub,
  options: { cursor: string; failing: (failing: boolean) => void; stopped: () => void },
): LiveSubscription => {
  const reload = async (run: () => Promise<void>) => {
    try {
      await run();
      options.failing(false);
    } catch (error) {
      options.failing(true);
      throw error;
    }
  };
  return liveConnection("/api/ai/live").subscribe(
    "user",
    {},
    {
      cursor: options.cursor,
      parse: (data) => AiInvalidationSchema.parse(data),
      apply: (events) => reload(() => hub.apply(events.map((event) => event.data))),
      resync: () => reload(hub.resync),
      revoked: options.stopped,
      unavailable: options.stopped,
    },
  );
};

/** What `followMessageDrafts` needs of the page's chat controller. */
type DraftReader = {
  activeConversationId: () => string | null;
  draftOf: (conversationId: string) => { revision: number } | null;
  loadDraft: (conversationId: string) => Promise<unknown>;
};

/**
 * Follows the person's text in the input of their chats, on the same socket: a chat whose text this page has read is read
 * again once another device saved it. Reading it again needs no error of its own, because a save that starts from an old
 * version shows both texts. A recording of the person that changed comes on the same channel, and the hub reloads the views
 * that show it.
 */
export const followMessageDrafts = (chat: DraftReader, hub: AssistantLiveHub, cursor: string): void => {
  const readOpen = async () => {
    const opened = chat.activeConversationId();
    if (opened) await chat.loadDraft(opened);
  };
  onMount(() => {
    const opened = chat.activeConversationId();
    // The page could not bring the text along when it opened.
    if (opened && !chat.draftOf(opened)) void readOpen();
  });
  live.create({
    url: "/api/ai/live",
    channel: "draft",
    scope: () => ({}),
    cursor,
    parse: (data) => AiDraftChangedSchema.or(AiRecordingsChangedSchema).parse(data),
    apply: async (events) => {
      const newest = new Map<string, number>();
      const recorded = new Set<string>();
      for (const { data } of events)
        if (data.type === "ai.draft_changed") newest.set(data.conversationId, data.revision);
        else recorded.add(data.conversationId);
      const older = [...newest].filter(([id, revision]) => (chat.draftOf(id)?.revision ?? revision) < revision);
      await Promise.all([...older.map(([id]) => chat.loadDraft(id)), recorded.size > 0 && hub.recordingsChanged(recorded)]);
    },
    resync: async () => {
      await Promise.all([readOpen(), hub.recordingsChanged(null)]);
    },
  });
};

const AssistantLiveContext = createContext<AssistantLiveHub>();

export const AssistantLiveProvider = (props: { value: AssistantLiveHub; children: JSX.Element }) => (
  <AssistantLiveContext.Provider value={props.value}>{props.children}</AssistantLiveContext.Provider>
);

export const useAssistantLive = (): AssistantLiveHub => {
  const live = useContext(AssistantLiveContext);
  if (!live) throw new Error("Assistant live context is unavailable");
  return live;
};

export const matchesAssistantInvalidation = (domains: readonly AssistantLiveDomain[], input: { conversationId?: string } = {}) => {
  const domainSet = new Set(domains);
  return (invalidation: AssistantLiveInvalidation): boolean => {
    if (![...invalidation.domains].some((domain) => domainSet.has(domain))) return false;
    if (input.conversationId && invalidation.conversationIds && !invalidation.conversationIds.has(input.conversationId)) return false;
    return true;
  };
};
