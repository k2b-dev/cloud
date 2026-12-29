import { isComposingKey } from "@k2b/stdlib/browser";
import { onCleanup, onMount } from "solid-js";
import { rotateRight } from "../geometry";
import { markAction, takeBack } from "./markKeys";
import type { EditorModel } from "./model";

/** The editor that a person used last. With two of them on one page, only this one hears keys pressed outside of both. */
let used: HTMLElement | undefined;

const writes = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || (target.matches("input, textarea, select") && !target.matches("[type=radio], [type=range]")));

export const isSave = (event: KeyboardEvent) =>
  (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "s";

/** Keys that work everywhere in the editor. Inside a menu, a dialog or a text field, they belong to those, except for saving. */
export const createShortcuts = (root: () => HTMLElement, model: EditorModel) => {
  const { session, view } = model;
  const rotate = (times: number) => {
    if (model.area() !== "crop") return;
    session.edit((state) => Array.from({ length: times }).reduce<typeof state>(rotateRight, state));
  };
  const plain: Record<string, () => void> = {
    r: () => rotate(1),
    o: () => model.setBefore(true),
    "+": view.zoomIn,
    "=": view.zoomIn,
    "-": view.zoomOut,
    "?": () => model.showKeys(true),
  };
  const shifted: Record<string, () => void> = {
    r: () => rotate(3),
    o: () => model.area() !== "crop" && model.compare(),
    a: () => model.area() === "adjust" && session.auto(),
  };

  /** The whole editor. The strip with the pictures stands beside the root. */
  const whole = () => root().parentElement ?? root();
  const isMine = ({ target }: Event) => {
    // While another photo is being opened, a key would still reach this one.
    if (root().inert) return false;
    if (target instanceof Node && whole().contains(target)) return true;
    return target === document.body && used === root();
  };
  const actionFor = (event: KeyboardEvent): (() => void) | undefined => {
    const key = event.key.toLowerCase();
    // There is no photo yet that a tool could change. The browser must not offer to save its page instead.
    if (model.standIn) return isSave(event) ? () => {} : key === "escape" ? model.close : undefined;
    const mark = model.area() === "mark" ? markAction(model.marking, event) : undefined;
    if (mark) return mark;
    if (event.ctrlKey || event.metaKey) {
      if (key === "z") return event.shiftKey ? session.redo : session.undo;
      if (key === "y") return session.redo;
      return isSave(event) ? () => void model.main().run() : undefined;
    }
    if (event.altKey) return undefined;
    // Digits by their place on the keyboard: with Shift, `key` is another sign on every layout.
    if (event.code === "Digit1") return event.shiftKey ? view.fit : () => model.setArea("crop");
    if (event.code === "Digit2" && !event.shiftKey) return () => model.setArea("adjust");
    if (event.code === "Digit3" && !event.shiftKey) return () => model.setArea("mark");
    if (event.code === "Digit4" && !event.shiftKey) return () => model.setArea("export");
    if (event.code === "Digit0" && event.shiftKey) return () => view.zoomTo(1);
    if (key === "escape") return model.close;
    return (event.shiftKey && shifted[key]) || (event.shiftKey && /[a-z]/.test(key) ? undefined : plain[key]);
  };

  onMount(() => {
    const press = (event: KeyboardEvent) => {
      // An input method writes with this key, also with the one that ends a word in Safari.
      if (isComposingKey(event)) return;
      // A key that is held on a button presses it again and again.
      if (event.repeat && event.key === "Enter" && isMine(event) && !writes(event.target)) event.preventDefault();
      if (event.defaultPrevented || (writes(event.target) && !isSave(event)) || !isMine(event)) return;
      const action = actionFor(event);
      if (!action) return;
      event.preventDefault();
      if (event.repeat && !["+", "=", "-"].includes(event.key)) return;
      action();
    };
    let isTaken = false;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || isComposingKey(event) || event.defaultPrevented || !isMine(event)) return;
      // While the key is held, it does nothing more, and the dialog does not close either.
      if (!event.repeat) {
        const isPanelOpen = root().querySelector('[aria-expanded="true"]') !== null;
        const action = model.area() === "mark" && !isPanelOpen ? takeBack(model.marking) : undefined;
        action?.();
        isTaken = action !== undefined;
      }
      if (!isTaken) return;
      event.preventDefault();
      event.stopPropagation();
    };
    const release = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() === "o") model.setBefore(false);
    };
    const away = () => model.setBefore(false);
    const use = () => {
      used = root();
    };
    use();
    const place = whole();
    place.addEventListener("pointerdown", use, true);
    place.addEventListener("focusin", use);
    // On the window, after the document: there `@k2b/ui` closes what is open with Escape, wherever the focus is. An open
    // panel, list or dialog takes the key first, and the editor closes only when there is none.
    window.addEventListener("keydown", press);
    // What a person takes back inside the editor comes first: before a dialog of the caller, which listens on the document.
    document.addEventListener("keydown", escape, true);
    document.addEventListener("keyup", release);
    window.addEventListener("blur", away);
    onCleanup(() => {
      if (used === root()) used = undefined;
      place.removeEventListener("pointerdown", use, true);
      place.removeEventListener("focusin", use);
      window.removeEventListener("keydown", press);
      document.removeEventListener("keydown", escape, true);
      document.removeEventListener("keyup", release);
      window.removeEventListener("blur", away);
    });
  });
};
