import { lazyAction } from "./lazy-action";

/**
 * The Assistant's rare dialogs load when someone opens them, so they stay out of the chat's first frame: the chat's
 * settings, a Skill's link and what Personalization learned. Every caller opens them through here; a static import of their modules would pull them
 * back into the island.
 */
const chatSettings = lazyAction(() => import("./v2/AssistantChatSettingsV2"));
const skillLink = lazyAction(() => import("./skill-link-dialog"));
const learning = lazyAction(() => import("./v2/AssistantLearningActivityV2"));

const pageLocale = () => (typeof document === "undefined" ? "en" : document.documentElement.lang || "en");

type ChatSettingsModule = typeof import("./v2/AssistantChatSettingsV2");

/** The chat's settings (name, description, pin, search index), on v2. */
export const openAssistantChatSettingsV2 = (...args: Parameters<ChatSettingsModule["openChatSettingsV2"]>) =>
  chatSettings(pageLocale(), (module) => module.openChatSettingsV2(...args));

/** A Skill's Cloud link: that Skill's editor over the page or the panel, with the list of Skills behind it. */
export const openAssistantSkillLink = (skillId: string) => skillLink(pageLocale(), (module) => module.openAssistantSkillLink(skillId));

/** What Gustav learned for Personalization, run by run. */
export const openLearningActivity = () => learning(pageLocale(), (module) => module.openLearningActivityV2(pageLocale()));
