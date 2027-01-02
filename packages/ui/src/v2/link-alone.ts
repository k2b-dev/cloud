import { isServer } from "solid-js/web";

// Whether the links of a place stand alone, such as a name among the facts, or in a sentence, such as "Order by Lea
// Sommer". CSS sees no text beside an element, so the part that holds the place reads what it was given while it
// renders: the same on the server and in the browser, and nothing is measured. An element that it does not know counts as
// words, whatever it holds, because its words can come later and nobody would read them again. A `Text` or an `Inline`
// inside cannot know what stands around it, so it only says what it holds (`data-links`), and the place decides. Who says
// nothing keeps the line under its links, so a mistake never hides a link (look.md, "Content links").

const word = /[\p{L}\p{N}]/u;
/** The only parts that stand beside a link without making a sentence of it. */
const beside = new Set(["k2-icon", "k2-mk", "k2-av", "k2-avs", "k2-dot", "k2-chip", "k2-btn", "k2-tools"]);

/** Letters or digits; "," or "·" between two links are none (the server may hold "&" as an entity). */
const says = (text: string) => word.test(text.replace(/&#?\w+;/g, ""));

/** The classes of a rendered part, and whether it says that it holds only links. The server holds its markup, the browser its element. */
const read = (part: object) => {
  if (isServer) {
    const tag = "t" in part && typeof part.t === "string" ? (/^<\w(?:[^>"]|"[^"]*")*>/.exec(part.t)?.[0] ?? "") : "";
    return { names: /\sclass="([^"]*)"/.exec(tag)?.[1], links: /\sdata-links[=\s>]/.test(tag.replace(/"[^"]*"/g, '""')) };
  }
  return part instanceof Element ? { names: part.getAttribute("class"), links: part.hasAttribute("data-links") } : {};
};

/**
 * Set when `content` (already resolved) holds links and no words beside them: the value of `data-link-alone` for a part
 * that holds a place, and of `data-links` for a `Text` or an `Inline`, which stands in a place of something else. Such a
 * part can get words later and takes `data-links` away then, which brings back the line of its own links but not of one
 * beside it. So it counts only without another link beside it.
 */
export const linkAlone = (content: unknown): "" | undefined => {
  let links = 0;
  let holders = 0;
  for (const part of Array.isArray(content) ? content : [content]) {
    if (part === undefined || part === null || typeof part === "boolean") continue;
    if (typeof part !== "object") {
      if (says(String(part))) return undefined;
      continue;
    }
    const held = read(part);
    const names = held.names?.split(/\s+/) ?? [];
    if (names.includes("k2-link")) links++;
    else if (held.links) holders++;
    else if (!names.some((name) => beside.has(name))) return undefined;
  }
  return (links > 0 && holders === 0) || (links === 0 && holders === 1) ? "" : undefined;
};
