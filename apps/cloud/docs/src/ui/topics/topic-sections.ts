export type TopicSectionKind = "example" | "choice" | "parts" | "missing" | "rules" | "next";

/** Fixed section headings; a heading ending in "?" is the choice ("List or table?"), every other one shows examples. */
const sectionKind = (heading: string): TopicSectionKind => {
  if (heading === "Parts") return "parts";
  if (heading === "Not in v2 yet") return "missing";
  if (heading === "Do and don't") return "rules";
  if (heading === "Next") return "next";
  if (heading.endsWith("?")) return "choice";
  return "example";
};

/** Splits lines at headings of one depth, never inside a code block. */
const splitAt = (lines: readonly string[], marker: "## " | "### ") => {
  const head: string[] = [];
  const parts: { heading: string; lines: string[] }[] = [];
  let fence: string | undefined;
  for (const line of lines) {
    const opener = line.match(/^(`{3,}|~{3,})/)?.[1];
    if (fence && line.startsWith(fence)) fence = undefined;
    else if (!fence && opener) fence = opener;
    else if (!fence && line.startsWith(marker)) {
      parts.push({ heading: line.slice(marker.length).trim(), lines: [] });
      continue;
    }
    (parts.at(-1)?.lines ?? head).push(line);
  }
  return { head, parts };
};

/** Shared by the page renderer and the link check. Only example sections keep `###` headings with IDs. */
export const splitTopicSections = (lines: readonly string[]) => {
  const { head, parts } = splitAt(lines, "## ");
  const sections = parts.map(({ heading, lines }) => {
    const kind = sectionKind(heading);
    if (kind === "example") return { heading, kind, lines, subsections: [] };
    const split = splitAt(lines, "### ");
    return { heading, kind, lines: split.head, subsections: split.parts };
  });
  return { head, sections };
};
