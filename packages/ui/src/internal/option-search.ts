/** From this many options on, a list that opens has a search at its top. */
const searchFrom = 8;

/**
 * Whether the list of a selection opens with a search: as the page says (`given`), else from eight options on. An entry
 * with an empty value clears the choice. Nobody looks for it, so it does not count.
 */
export const opensWithSearch = (options: readonly { value: string }[], given?: boolean): boolean =>
  given ?? options.filter((option) => option.value !== "").length >= searchFrom;
