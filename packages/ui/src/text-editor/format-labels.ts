/** What the first part of the editor knows of the formats. Their edits are in `format.ts`, which loads after it. */
import { Facet } from "@codemirror/state";

/** Insertion text follows the editor's inherited locale, including keyboard commands. */
export const formatLabels = Facet.define<
  { link: string; column: (column: number) => string },
  { link: string; column: (column: number) => string }
>({
  combine: (values) => values[0] ?? { link: "Link", column: (column) => `Column ${column}` },
});

/** Named Markdown marks or an app's single-line paired delimiter (for example Notebook's `==`). */
export type InlineFormat = "bold" | "italic" | "code" | "strike" | "link" | { marker: string };
