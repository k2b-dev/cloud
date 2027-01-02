import type { notebookWorkspaceMessages } from "../../messages";

type Words = ReturnType<typeof notebookWorkspaceMessages.resolve>["t"];

/** What the first button of the bar can say, in the words the tool for that kind of line has; a heading by its level, 0 is normal text. */
export const headingNames = (t: Words) => [t.normalText, t.heading1, t.heading2, t.heading3, t.heading4, t.heading5, t.heading6];
export const listNames = (t: Words) => ({ bullet: t.bulletList, ordered: t.numberedList, task: t.checklist });
/** Every word of the button: it is as wide as the longest. */
export const textStyleNames = (t: Words) => [...headingNames(t), ...Object.values(listNames(t)), t.quote, t.codeBlock];
