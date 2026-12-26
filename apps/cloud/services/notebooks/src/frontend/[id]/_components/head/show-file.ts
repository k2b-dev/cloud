/** Marks a file or picture of the text for a moment after its panel led there; `root` is the text as the page draws it. */
export const markFile = (root: ParentNode, id: string): void => {
  const file = root.querySelector<HTMLElement>(`[src*="/attachments/${CSS.escape(id)}/"], [href*="/attachments/${CSS.escape(id)}/"]`);
  // An animation changes no attribute, so the editor's own drawing of its text is left alone.
  file?.animate?.({ boxShadow: ["0 0 0 3px var(--k2-blue)", "0 0 0 3px transparent"] }, { duration: 1500, easing: "ease-in" });
};
