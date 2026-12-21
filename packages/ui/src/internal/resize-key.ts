import { isComposingKey } from "@k2b/stdlib/browser";

/** A separator moves along one axis. Its owner supplies the direction, unit, step and limits. */
export const resizeKey = (event: KeyboardEvent, vertical: boolean) => {
  if (event.defaultPrevented || isComposingKey(event) || event.altKey || event.ctrlKey || event.metaKey) return;
  const key = event.key;
  if (key === "Home" || key === "End" || key === "Enter" || key === "Escape") return key;
  if (key === (vertical ? "ArrowLeft" : "ArrowUp")) return -1;
  if (key === (vertical ? "ArrowRight" : "ArrowDown")) return 1;
};

/** The pointer can be over a different control when Escape is pressed. Keep the enclosing panel open. */
export const onResizeEscape = (doc: Document, rollback: () => void) => {
  const cancel = (event: KeyboardEvent) => {
    if (resizeKey(event, true) !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    rollback();
  };
  doc.addEventListener("keydown", cancel, true);
  return () => doc.removeEventListener("keydown", cancel, true);
};
