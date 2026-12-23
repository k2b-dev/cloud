/** A comment's words with the text right before and after them. */
export type AnnotationSelector = { quote: string; prefix: string; suffix: string };

export const passageStandsAt = (text: string, from: number, selector: AnnotationSelector) =>
  text.slice(from, from + selector.quote.length) === selector.quote &&
  text.slice(Math.max(0, from - selector.prefix.length), from) === selector.prefix &&
  text.slice(from + selector.quote.length, from + selector.quote.length + selector.suffix.length) === selector.suffix;

/**
 * Creation may use a caller's precise offset; recovery always requires unique context. The server and the editor use
 * it, so this file imports nothing: the server's anchors (annotation-anchors.ts) read the shared text's document.
 */
export const locateAnnotation = (text: string, selector: AnnotationSelector, offsetHint?: number): number | null => {
  if (offsetHint !== undefined && offsetHint <= text.length && passageStandsAt(text, offsetHint, selector)) return offsetHint;
  const needle = selector.prefix + selector.quote + selector.suffix;
  const match = text.indexOf(needle);
  if (match < 0 || text.indexOf(needle, match + 1) >= 0) return null;
  return match + selector.prefix.length;
};
