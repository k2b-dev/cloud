/** One page of the notes table, on first render and as it scrolls. */
export const NOTES_PER_PAGE = 50;
/** Longest free search. A longer text is dropped and reported, never cut silently. */
export const NOTES_SEARCH_MAX = 200;
/** Last page the list opens. */
export const NOTES_PAGE_MAX = 100_000 / NOTES_PER_PAGE;
