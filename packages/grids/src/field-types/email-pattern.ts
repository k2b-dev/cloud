/** The pattern the field editor offers for an e-mail address. */
export const EMAIL_PATTERN = "^[^ @]+@[^ @]+\\.[^ @]{2,}$";

/** Text fields have no format of their own: an e-mail field is one with the editor's pattern or a template's. */
export const emailPatterns: ReadonlySet<string> = new Set([
  EMAIL_PATTERN,
  "^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$",
  "^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$",
]);
