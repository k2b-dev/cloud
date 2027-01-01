import { isServer } from "solid-js/web";

// Whether the links of a place stand alone, such as a name among the facts, or in a sentence, such as "Order by Lea
// Sommer". CSS sees no text beside an element, so the part that holds the place reads what it was given while it
// renders: the same on the server and in the browser, and nothing is measured. A `Text` or an `Inline` inside cannot know
// what stands around it, so it only says what it holds (`data-links`), and the place decides. Who says nothing keeps the
// line under its links, so a mistake never hides a link (look.md, "Content links").

const word = /[\p{L}\p{N}]/u;
/** What holds letters beside a value without making a sentence of it: a mark, people, a chip, a button and its group. */
const beside = new Set(["k2-mk", "k2-av", "k2-avs", "k2-chip", "k2-btn", "k2-tools"]);

/** Letters or digits; "," or "·" between two links are none (the server may hold "&" as an entity). */
const says = (text: string) => word.test(text.replace(/&#?\w+;/g, ""));

/** What a rendered part is, whether it holds only links, and its words. The server holds its markup, the browser its element. */
const read = (part: object) => {
  if (isServer) {
    const markup = "t" in part && typeof part.t === "string" ? part.t : "";
    const tag = /^<\w(?:[^>"]|"[^"]*")*>/.exec(markup)?.[0] ?? "";
    return {
      names: /\sclass="([^"]*)"/.exec(tag)?.[1] ?? "",
      links: /\sdata-links[=\s>]/.test(tag.replace(/"[^"]*"/g, '""')),
      text: () => markup.replace(/<(?:[^>"]|"[^"]*")*>/g, ""),
    };
  }
  if (!(part instanceof Element)) return undefined;
  return { names: part.getAttribute("class") ?? "", links: part.hasAttribute("data-links"), text: () => part.textContent ?? "" };
};

/**
 * Set when `content` (already resolved) holds links and no words beside them: the value of `data-link-alone` for a part
 * that holds a place, and of `data-links` for a `Text` or an `Inline`, which stands in a place of something else.
 */
export const linkAlone = (content: unknown): "" | undefined => {
  let links = false;
  for (const part of Array.isArray(content) ? content : [content]) {
    if (part === undefined || part === null || typeof part === "boolean") continue;
    if (typeof part !== "object") {
      if (says(String(part))) return undefined;
      continue;
    }
    const held = read(part);
    const names = held?.names.split(/\s+/) ?? [];
    if (held?.links || names.includes("k2-link")) links = true;
    else if (!held || (!names.some((name) => beside.has(name)) && says(held.text()))) return undefined;
  }
  return links ? "" : undefined;
};
