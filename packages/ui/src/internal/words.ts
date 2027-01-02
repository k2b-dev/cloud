/**
 * Whether `text` holds `word` as a word of its own, also with a short ending ("Assistant settings", "den Assistenten
 * fragen"), but not inside a longer word ("Apply for assistantship", "Assistentenrechte").
 */
export const hasWord = (text: string, word: string): boolean =>
  new RegExp(`(?:^|[^\\p{L}\\p{N}])${word}\\p{L}{0,3}(?![\\p{L}\\p{N}])`, "iu").test(text);

/** The parts of a technical value (an address, a path, a dotted name, an ID), each with the run of signs that joins it to the next. */
export const signParts = (value: string): string[] => value.match(/[^/.?&=#:,;_@+-]*[/.?&=#:,;_@+-]+|[^/.?&=#:,;_@+-]+/g) ?? [];
