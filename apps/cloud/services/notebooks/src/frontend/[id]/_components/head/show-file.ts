/**
 * Marks a file or picture of the text for a moment after its panel led there; `root` is the text as the page draws it.
 * Book draws a file as a link to its address, the editor as a pill with its id. `line` is marked where the text stands as
 * it is written: the line, or the notice or table around it.
 */
export const markFile = (root: ParentNode, id: string, line?: () => HTMLElement | null): void => {
  const name = CSS.escape(id);
  const file =
    root.querySelector<HTMLElement>(`[data-attachment="${name}"], [src*="/attachments/${name}/"], [href*="/attachments/${name}/"]`) ??
    line?.();
  // An animation changes no attribute, so the editor's own drawing of its text is left alone.
  file?.animate?.({ boxShadow: ["0 0 0 3px var(--k2-blue)", "0 0 0 3px transparent"] }, { duration: 1500, easing: "ease-in" });
};
