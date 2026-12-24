/** A layer in the stack of `@ui-sdk/core`, reduced to what `standAbove` reads and gives. */
type OpenLayer = {
  el?: Element;
  active: () => boolean;
  contains: (target: Node) => boolean;
  modal: boolean | "pointer";
  /** A modal layer makes the page around it inert; this keeps `el` live until the returned function runs. */
  keep?: (el: HTMLElement) => () => void;
  /** What `standAbove` still has to give back. */
  releases?: (() => void)[];
};

/**
 * The layers open on this page, the topmost last; nothing until a script of v2 has loaded. `@ui-sdk/core` keeps them on
 * `globalThis`, so that its copies in separate scripts share one stack, and raises the number in the key when their
 * shape changes. `v2/behavior/open-layers.test.ts` fails when an update of the package does.
 */
export const openLayers = (): OpenLayer[] | undefined => {
  const page: { stack: OpenLayer[] } | undefined = Reflect.get(globalThis, Symbol.for("ui-sdk.layers@2"));
  return page?.stack;
};

/**
 * Stands `el` above the layers open now: while it is `active`, a press in it is no press outside them, and Escape is not
 * theirs. The layer answers neither itself, so what shows `el` closes it as it did. (`bindLayer` of core would take
 * Escape from it, and from a native popover open in it.) It joins only where a layer is open below, and this module
 * imports nothing, so a page without v2 pays these lines alone. Returns the function that takes it out again.
 */
export const standAbove = (el: HTMLElement, active: () => boolean): (() => void) => {
  const stack = openLayers();
  if (!stack?.length) return () => {};
  // The layers under another level of the same element keep it live already.
  const below = stack.slice(stack.findLastIndex((other) => other.el === el) + 1);
  const releases = below.flatMap((other) => (other.active() && other.keep ? [other.keep(el)] : []));
  const layer: OpenLayer = { el, active, contains: (target) => el.contains(target), modal: false, releases };
  stack.push(layer);
  return () => {
    const index = stack.indexOf(layer);
    if (index < 0) return;
    stack.splice(index, 1);
    // A level above that stays needs the element live still, and gives it back when it goes.
    const heir = stack.slice(index).find((other) => other.el === el);
    if (heir?.releases) heir.releases.push(...releases);
    else for (const release of releases) release();
  };
};
