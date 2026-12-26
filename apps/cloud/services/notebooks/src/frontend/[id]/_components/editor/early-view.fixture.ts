import { drawEarlyView } from "./early-view";

/** The early view of a note as a page of a notebook "book01" draws it for a person who may write. */
export const earlyViewOf = (text: string, options: Partial<Parameters<typeof drawEarlyView>[0]> = {}) =>
  drawEarlyView({
    text,
    mode: "rich",
    notebookId: "book01",
    locale: "en",
    editable: true,
    titleMeta: null,
    annotations: null,
    me: "writer",
    ...options,
  });
