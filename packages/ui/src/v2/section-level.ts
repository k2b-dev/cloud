import { createContext } from "solid-js";

/** A page has an h1, a dialog an h2 and a settings panel an h3. Keep the next heading level
 * here so dialogs can provide it without importing Section, which itself imports overlays. */
export const SectionLevel = createContext<2 | 3 | 4>(2);
