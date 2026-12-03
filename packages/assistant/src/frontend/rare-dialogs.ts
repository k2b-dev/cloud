import { lazyAction } from "./lazy-action";

/**
 * The Assistant's rare dialogs load when someone opens them, so they stay out of the chat's first frame: the chat's
 * settings and Personalize. Every caller opens them through here; a static import of their
 * modules would pull them back into the island.
 */
const prefs = lazyAction(() => import("./AssistantPrefsModals"));
const chatSettings = lazyAction(() => import("./v2/AssistantChatSettingsV2"));

const pageLocale = () => (typeof document === "undefined" ? "en" : document.documentElement.lang || "en");

type PrefsModule = typeof import("./AssistantPrefsModals");
type ChatSettingsModule = typeof import("./v2/AssistantChatSettingsV2");

/** The chat's settings (name, description, pin, search index), on v2. */
export const openAssistantChatSettingsV2 = (...args: Parameters<ChatSettingsModule["openChatSettingsV2"]>) =>
  chatSettings(pageLocale(), (module) => module.openChatSettingsV2(...args));

export const openAssistantPrefsModal = (...args: Parameters<PrefsModule["openAssistantPrefsModal"]>) =>
  prefs(pageLocale(), (module) => module.openAssistantPrefsModal(...args));
