/** Gustav as the author of his own views: no app answers for them, so Cloud names him where an app name would stand. */
export const GUSTAV_VIEW_APP = { appId: "assistant", appName: "Gustav" } as const;
/** The tools whose stored results are Gustav's own views; a choice in them is his question to the person. */
export const GUSTAV_VIEW_TOOLS: ReadonlySet<string> = new Set(["show", "present"]);
