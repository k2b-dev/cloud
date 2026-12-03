import { lazyAction } from "./lazy-action";

/**
 * The Assistant's rare dialogs load when someone opens them, so they stay out of the chat's first frame: the chat's
 * settings, the list of every chat and Personalize. Every caller opens them through here; a static import of their
 * modules would pull them back into the island.
 */
const editor = lazyAction(() => import("./AssistantConversationEditor"));
const allChats = lazyAction(() => import("./AssistantAllChatsDialog"));

const pageLocale = () => (typeof document === "undefined" ? "en" : document.documentElement.lang || "en");

type EditorModule = typeof import("./AssistantConversationEditor");
type AllChatsModule = typeof import("./AssistantAllChatsDialog");

export const openAssistantConversationEditor = (
  conversation: Parameters<EditorModule["openAssistantConversationEditor"]>[0],
  options?: Parameters<EditorModule["openAssistantConversationEditor"]>[1],
) => editor(pageLocale(), (module) => module.openAssistantConversationEditor(conversation, options));

export const openAssistantAllChatsDialog = (
  ...args: Parameters<AllChatsModule["openAssistantAllChatsDialog"]>
): Promise<void | undefined> => allChats(pageLocale(), (module) => module.openAssistantAllChatsDialog(...args));
