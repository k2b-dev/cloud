import { decodeHTML } from "entities";

/** The characters that a page draws for a reference such as `&eacute;` or `&#233;`. The server has the browser's list. */
export const charactersOf = (reference: string): string => decodeHTML(reference);
