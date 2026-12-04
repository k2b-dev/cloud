/**
 * The words of a control for its name in another place, such as an entry of a bar's "…": its text without what is
 * drawn only (`aria-hidden`) and without its keycaps (`Kbd`, which holds the caps of both keyboards and their names),
 * which that place shows apart or not at all.
 */
export const wordsOf = (element: Element): string => {
  const walk = (node: Node): string =>
    node.nodeType === 3
      ? (node.textContent ?? "")
      : node.nodeType === 1 && (node as Element).matches('[aria-hidden="true"], .k2-kbd')
        ? ""
        : [...node.childNodes].map(walk).join("");
  return walk(element).replace(/\s+/g, " ").trim();
};
