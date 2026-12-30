/**
 * How a `Dialog` learns of the pickers that unfold in it (`steps.ts`), by the content that scrolls in it: `true` as the
 * first one comes, `false` once the last one has folded. Both while no picker shows and with the height the dialog has
 * given its content. `anew` says that something has changed meanwhile: `true` the content or the window, `false` only the
 * status. The dialog alone decides about its top.
 */
export const dialogRooms: WeakMap<Element, (unfolds: boolean, anew?: boolean) => void> = /* @__PURE__ */ new WeakMap();
