/**
 * The one sentence of a draft that could not be loaded, created or previewed: its reason says what to do with the text
 * written so far, so it stands in place of the general words. Every other failed place only says what is missing.
 */
export const mailFailure = (reason: string | undefined, generic: string): string => {
  const said = reason?.trim() || generic;
  return /[.!?…]$/.test(said) ? said : `${said}.`;
};
