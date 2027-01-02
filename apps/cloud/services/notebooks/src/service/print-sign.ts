import { highlight } from "@k2b/stdlib";

/** A drawing's parts, each with its attributes. */
type Drawings = Record<string, (string | Record<string, string | undefined>)[][]>;

/**
 * A sign of the icon font as a drawing of its own: a PDF loads no font, so the page's `<i>` would print nothing. Null for
 * a name without a drawing. The drawings are large, so they load with the first sign that is printed.
 */
export const printSign = async (name: string): Promise<string | null> => {
  const filled = name.endsWith("-filled");
  const drawings: Drawings = filled
    ? (await import("@tabler/icons/tabler-nodes-filled.json")).default
    : (await import("@tabler/icons/tabler-nodes-outline.json")).default;
  const key = filled ? name.slice(0, -"-filled".length) : name;
  if (!Object.hasOwn(drawings, key)) return null;
  const parts = drawings[key]!.map(([tag, attributes]) =>
    typeof tag !== "string" || typeof attributes !== "object"
      ? ""
      : `<${tag}${Object.entries(attributes)
          .map(([attribute, value]) => ` ${attribute}="${highlight.escape(value ?? "")}"`)
          .join("")}></${tag}>`,
  );
  const ink = filled
    ? 'fill="currentColor"'
    : 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';
  return `<svg viewBox="0 0 24 24" ${ink} aria-hidden="true">${parts.join("")}</svg>`;
};
