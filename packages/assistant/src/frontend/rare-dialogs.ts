import { lazyAction } from "./lazy-action";

/**
 * The Assistant's rare dialogs load when someone opens them, so they stay out of the chat's first frame: the chat's
 * settings and a Skill's link. Every caller opens them through here; a static import of their modules would pull them
 * back into the island.
 */
const chatSettings = lazyAction(() => import("./v2/AssistantChatSettingsV2"));
const skillLink = lazyAction(() => import("./skill-link-dialog"));

const pageLocale = () => (typeof document === "undefined" ? "en" : document.documentElement.lang || "en");

type ChatSettingsModule = typeof import("./v2/AssistantChatSettingsV2");

/** The chat's settings (name, description, pin, search index), on v2. */
export const openAssistantChatSettingsV2 = (...args: Parameters<ChatSettingsModule["openChatSettingsV2"]>) =>
  chatSettings(pageLocale(), (module) => module.openChatSettingsV2(...args));

/** A Skill's Cloud link: that Skill's editor over the page; Back runs `onBack`. */
export const openAssistantSkillLink = (skillId: string, onBack: () => void) =>
  skillLink(pageLocale(), (module) => module.openAssistantSkillLink(skillId, onBack));
