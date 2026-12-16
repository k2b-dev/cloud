/**
 * Pointing at a title cut horizontally or clamped to a few lines shows all of it as the native hint.
 * Assistive technology reads the full text content either way.
 */
export const showTruncatedTitle = (event: PointerEvent & { currentTarget: HTMLElement }) => {
  const title = event.currentTarget;
  if (title.scrollWidth > title.clientWidth + 1 || title.scrollHeight > title.clientHeight + 1) title.title = title.textContent ?? "";
  else title.removeAttribute("title");
};
