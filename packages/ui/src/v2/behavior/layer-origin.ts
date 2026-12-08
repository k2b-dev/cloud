/**
 * Where a popup at the end of the page comes from (`PageLayer`): a row's context menu stands outside the row's list,
 * so a list that keeps its focused row mounted asks here which of its rows the focus in such a popup belongs to.
 */
const origins = new WeakMap<Element, () => Element | undefined>();

export const setLayerOrigin = (layer: Element, from: () => Element | undefined) => origins.set(layer, from);

/** The thing a popup in a page layer belongs to, for an element inside that popup; nothing for any other element. */
export const layerOrigin = (element: Element): Element | undefined => {
  for (let node: Element | null = element; node; node = node.parentElement) {
    const from = origins.get(node);
    if (from) return from();
  }
  return undefined;
};
