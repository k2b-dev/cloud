/**
 * The name assistive technology hears for a control, for its name in another place, such as an entry of a bar's "…",
 * in the order of the accessible name computation (accname): the nodes of `aria-labelledby` in their order, also a
 * hidden one, else `aria-label`, else its words, else `title`. Its words leave out what is hidden (`hidden`, an inline
 * `display: none`, `aria-hidden`) and its keycaps (`Kbd`), which that place shows apart; words hidden only from the eye
 * stay. It reads no layout.
 */
export const wordsOf = (control: Element): string => {
  const hidden = (element: HTMLElement) =>
    !!element.hidden || element.style?.display === "none" || element.getAttribute("aria-hidden") === "true";
  // `referenced`: inside a node of `aria-labelledby`, whose own `aria-labelledby` no longer counts; `reveal`: inside a
  // hidden one of them, whose hidden words count too
  const name = (element: HTMLElement, referenced: boolean, reveal: boolean): string => {
    const labels = referenced
      ? []
      : (element.getAttribute("aria-labelledby") ?? "").split(/\s+/).flatMap((id) => element.ownerDocument.getElementById(id || "-") ?? []);
    if (labels.length > 0) return ` ${labels.map((label) => name(label, true, reveal || hidden(label))).join(" ")} `;
    // a label stands for the whole node, as a word of its own between the words around it
    const said = element.getAttribute("aria-label")?.trim();
    if (said) return ` ${said} `;
    const words = [...element.childNodes]
      .map((child) =>
        child.nodeType === 3
          ? (child.textContent ?? "")
          : child.nodeType === 1 && !(child as Element).matches(".k2-kbd") && (reveal || !hidden(child as HTMLElement))
            ? name(child as HTMLElement, referenced, reveal)
            : "",
      )
      .join("");
    return words.trim() ? words : (element.getAttribute("title") ?? "");
  };
  return name(control as HTMLElement, false, false)
    .replace(/\s+/g, " ")
    .trim();
};
