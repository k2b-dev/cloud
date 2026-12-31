import { isServer } from "solid-js/web";

// Whether the links of a place stand alone, such as a name among the facts, or in a sentence, such as "Order by Lea
// Sommer". CSS sees no text beside an element, so the part that holds the place reads what it was given while it
// renders: the same on the server and in the browser, and nothing is measured. A place that says nothing keeps the
// line under its links, so a mistake never hides a link (look.md, "Content links").

const word = /[\p{L}\p{N}]/u;
/** What stands beside a value without making a sentence of it: a symbol, a mark, a person, a dot, a chip, a button. */
const beside = new Set(["k2-icon", "k2-mk", "k2-av", "k2-dot", "k2-chip", "k2-btn"]);

/** Letters or digits; "," or "·" between two links are none (the server may hold "&" as an entity). */
const says = (text: string) => word.test(text.replace(/&#?\w+;/g, ""));

/** The classes of a rendered part. The server holds its markup, the browser its element. */
const classesOf = (part: object): readonly string[] => {
  const names = isServer
    ? "t" in part && typeof part.t === "string"
      ? /^<\w(?:[^>"]|"[^"]*")*?\sclass="([^"]*)"/.exec(part.t)?.[1]
      : undefined
    : part instanceof Element
      ? part.getAttribute("class")
      : undefined;
  return names?.split(/\s+/) ?? [];
};

/**
 * The value of `data-link-alone` for a place that holds `content` (already resolved): set when it holds links and no
 * words beside them. In a line of `text` every other part counts as words, unless it is known to be none. Between
 * `things`, which a gap parts (an `Inline`, a bar), only bare text does.
 */
export const linkAlone = (content: unknown, place: "text" | "things" = "text"): "" | undefined => {
  let links = false;
  for (const part of Array.isArray(content) ? content : [content]) {
    if (part === undefined || part === null || typeof part === "boolean") continue;
    if (typeof part !== "object") {
      if (says(String(part))) return undefined;
      continue;
    }
    const classes = classesOf(part);
    if (classes.includes("k2-link")) links = true;
    else if (place === "text" && !classes.some((name) => beside.has(name))) return undefined;
  }
  return links ? "" : undefined;
};
