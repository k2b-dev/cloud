/**
 * Keyboard event helpers.
 */

/**
 * Whether a key event belongs to an input method's composition (Japanese, Chinese, Korean and others) instead of to
 * the page. While a person composes, Enter confirms the composed characters, so a handler that submits, sends or
 * commits on Enter must ignore it. Safari sends the Enter that ends a composition with `isComposing` false and
 * `keyCode` 229, so both are checked.
 *
 * @example
 * input.addEventListener("keydown", (event) => {
 *   if (event.key !== "Enter" || isComposingKey(event)) return;
 *   submit();
 * });
 */
export const isComposingKey = (event: Pick<KeyboardEvent, "isComposing" | "keyCode">): boolean =>
  event.isComposing || event.keyCode === 229;
