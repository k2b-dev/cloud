/** KaTeX source syntax, shared by the math widgets and every decoration that must leave math alone. */
// Delimiters cannot nest. Stop at a new opening delimiter so malformed pasted
// brackets cannot consume a later formula or repeatedly scan the document tail.
export const blockMathPattern = (): RegExp => /\$\$([^$]+)\$\$|\\\[((?:(?!\\\[).)*?)\\\]/gs;
export const inlineMathPattern = (): RegExp => /(?<!\$)\$(?!\$)([^\n$]+)\$(?!\$)|\\\(((?:(?!\\\()[^)\n])*?)\\\)/g;
export const hasMathMarker = (text: string): boolean => /\$|\\[()[\]]/.test(text);
/** What decides in these lines where formulas start and end, nothing for lines without a formula's mark. As long as it
 *  stays the same, an edit only moves the formulas. */
export const mathMarkers = (text: string): string => (hasMathMarker(text) ? String(text.match(/\$+|\\[()[\]]|\)|\n/g)) : "");
