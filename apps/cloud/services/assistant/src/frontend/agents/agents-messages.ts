import { i18n } from "@k2b/stdlib";

/** The words of the part that lists the agents of a person. */
export const agentsMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      agents: "Agents",
      search: "Search",
      waiting: "Waits for you",
      skills: "Skills",
      shared: "Shared",
      noShared: "None yet",
      threads: "Threads",
      chat: "Chat",
      loading: "Agents are loading",
      privateChats: "Every person has a chat of their own with this agent, which only they can see.",
      own: "your agent",
      sharedKind: "shared agent",
      privateKind: "shared agent with private chats",
      works: "works right now",
      waits: ({ count }: { count: number }) =>
        count === 1 ? "1 thing waits for you" : `${count.toLocaleString("en")} things wait for you`,
      failedTitle: "Loading the agents failed",
      failed: "Cloud did not answer. Check your connection and try again.",
      failedKept: "Cloud did not answer, so this list may be out of date. Check your connection and try again.",
      retry: "Try again",
      pages: ({ name }: { name: string }) => `Pages of ${name}`,
    },
    de: {
      agents: "Agenten",
      search: "Suchen",
      waiting: "Wartet auf dich",
      skills: "Skills",
      shared: "Geteilt",
      noShared: "Noch keine",
      threads: "Vorgänge",
      chat: "Chat",
      loading: "Agenten werden geladen",
      privateChats: "Jede Person hat mit diesem Agenten einen eigenen Chat, den nur sie sieht.",
      own: "dein Agent",
      sharedKind: "geteilter Agent",
      privateKind: "geteilter Agent mit privaten Chats",
      works: "arbeitet gerade",
      waits: ({ count }: { count: number }) =>
        count === 1 ? "1 Sache wartet auf dich" : `${count.toLocaleString("de")} Sachen warten auf dich`,
      failedTitle: "Die Agenten wurden nicht geladen",
      failed: "Cloud hat nicht geantwortet. Prüfe deine Verbindung und versuche es noch einmal.",
      failedKept:
        "Cloud hat nicht geantwortet, deshalb ist diese Liste vielleicht veraltet. Prüfe deine Verbindung und versuche es noch einmal.",
      retry: "Erneut versuchen",
      pages: ({ name }: { name: string }) => `Seiten von ${name}`,
    },
  },
});

export type AgentsText = ReturnType<(typeof agentsMessages)["resolve"]>["t"];
