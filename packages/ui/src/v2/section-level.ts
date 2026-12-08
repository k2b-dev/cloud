import { createContext } from "solid-js";

/**
 * The level of a `Section`'s heading where it sets none itself: 2 on a page, under its one `h1` (a record's name, an
 * error's code); 3 in a `Dialog`, whose own title is the `h2` and which provides it for what it holds. A module of its
 * own, so the dialog provides it without importing the sections (which import buttons, menus and so dialogs).
 */
export const SectionLevel = createContext<2 | 3>(2);
