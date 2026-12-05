/**
 * The name assistive technology hears for a control, for its name in another place, such as an entry of a bar's "…",
 * in the order of the accessible name computation (accname): the nodes of `aria-labelledby` in their order, also a
 * hidden one, else `aria-label`, else its words, else `title`. An image in it says its `alt`, a drawing (`svg`) its
 * own `title` (never its `desc`, which describes and does not name). Its words leave out what is hidden (`hidden`, an
 * inline `display: none`, `aria-hidden`), an image or drawing shown only for the look (`role="presentation"` or
 * `"none"`, unless a label of its own names it, which overrules that role) and its keycaps (`Kbd`), which that place shows apart; words hidden only from the eye stay. It reads no
 * layout: an inline `display: none` counts as it stands when the name is read, but a fold does not follow a change of
 * `style` alone (bar-fold.ts); v2 hides with `hidden` and `aria-hidden`.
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
    if (element.localName === "img") return ` ${element.getAttribute("alt") ?? element.getAttribute("title") ?? ""} `;
    if (element.localName === "svg") return ` ${[...element.children].find((child) => child.localName === "title")?.textContent ?? ""} `;
    const words = [...element.childNodes]
      .map((child) =>
        child.nodeType === 3
          ? (child.textContent ?? "")
          : child.nodeType === 1 &&
              !(child as Element).matches(
                '.k2-kbd, :is(img, svg):is([role="presentation"], [role="none"]):not([aria-label], [aria-labelledby])',
              ) &&
              (reveal || !hidden(child as HTMLElement))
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
