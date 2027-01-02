/** The history opens over the note: the note keeps its place, closes what stands over it, and sends what is still on its way. */
export const HISTORY_OPENS_EVENT = "notebooks.history.opens";
export type HistoryOpensEventDetail = {
  /** The history reads the note once this has settled, so the last typed words are part of it. */
  after: (sent: Promise<unknown>) => void;
};
