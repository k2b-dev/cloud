import { normalizeTag } from "@k2b/editor/markdown/lib/tags";

/** The colour of a tag, one of four: the same name has the same one everywhere. */
const tagTone = (name: string): number => Array.from(name).reduce((sum, letter) => sum + letter.charCodeAt(0), 0) % 4;

/** The class and the colour of a tag's label (styles/tag.port.css). `k2-ui` brings the colours to where v2 is not. */
export const tagLook = (tag: string) => ({ class: "k2-ui nb-tag", "data-tone": tagTone(normalizeTag(tag)) });

/** The same look for the row of a menu of `@k2b/ui`, which takes a name and a class. */
export const tagRowClass = (tag: string) => `k2-ui nb-tag-row nb-tag-tone-${tagTone(normalizeTag(tag))}`;

/**
 * A tag as it looks everywhere: in the text, a notice and a table, in Book, the PDF, the lists and under the title. `TagLabel`
 * is the same for Solid. `attributes` are finished HTML.
 */
export const tagLabelHtml = (tag: string, element: "a" | "button" | "span" = "span", attributes = "", classes = ""): string => {
  const look = tagLook(tag);
  const name = normalizeTag(tag).replace(/[&<>"]/g, (sign) => `&#${sign.charCodeAt(0)};`);
  return `<${element} class="${look.class}${classes && ` ${classes}`}" data-tone="${look["data-tone"]}"${attributes}><i>#</i>${name}</${element}>`;
};
