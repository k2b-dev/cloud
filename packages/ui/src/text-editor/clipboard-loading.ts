import type { EditorSelection } from "@codemirror/state";
import { type EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { deferredParts, loadDeferredParts, preloadParts } from "./clipboard";
import type { TableHost } from "./table";
import { CELLS } from "./table-lines";

/** What waits for the later part: where the person asked for it, and everything that has happened in the text since. */
export type Waiting = { selection: EditorSelection; since: ViewUpdate[] };
export const waiting = new WeakMap<EditorView, Set<Waiting>>();
export const addWaiting = <T extends Waiting>(view: EditorView, own: T): T => {
  waiting.set(view, (waiting.get(view) ?? new Set<Waiting>()).add(own));
  return own;
};

/** A paste that waits; `replayPaste` brings it in. */
export type PendingPaste = Waiting & {
  target: EventTarget | null;
  /** What the field of a table held. */
  text: string | false | null;
  /** What its table showed. */
  shown: string | false | null;
  focused: Element | null;
  range: Range | null;
  clipboard: DataTransfer;
  recover: () => void;
};

/** Preload on focus and hold a paste until the later part can bring it in. */
export const clipboardLoading = (getHost: (view: EditorView) => TableHost | null, syncSelection?: (view: EditorView) => void) =>
  ViewPlugin.define((view) => {
    let pending = false;
    const paste = (event: ClipboardEvent) => {
      const { clipboardData: data, target } = event;
      if (view.state.readOnly || deferredParts() || !data) return;
      const field = target instanceof Element && target.closest(".k2b-ste-field");
      const text = data.getData("text/plain");
      const html = data.getData("text/html");
      const images = [...data.files].filter((file) => file.type.startsWith("image/"));
      // Plain text needs nothing that is still loading, unless it holds a table or goes into several cells.
      if (
        !html &&
        !data.getData(CELLS) &&
        !images.length &&
        !/[\t|]/.test(text) &&
        !(field && (/[\r\n]/.test(text) || field.closest("[data-range]")))
      )
        return;
      event.preventDefault();
      const host = getHost(view);
      // Pictures alone need nothing that is still loading. The page around the editor may take them from this event too.
      if (images.length && !text && !html) return host?.onDroppedImages?.(images.length, images);
      event.stopImmediatePropagation();
      // The browser empties the clipboard of the event after it.
      const clipboard = new DataTransfer();
      const files = new DataTransfer();
      for (const type of ["text/plain", "text/html", CELLS]) if (data.getData(type)) clipboard.setData(type, data.getData(type));
      for (const file of data.files) {
        clipboard.items.add(file);
        files.items.add(file);
      }
      // Without a second paste event in the editor, the files still reach the host and the page around it, once. That page
      // is the one of the paste, also when the editor is gone by then.
      const { parentElement } = view.dom;
      const passFiles = () => {
        if (images.length) host?.onDroppedImages?.(images.length, images);
        if (files.files.length)
          parentElement?.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: files }));
      };
      const recover = () => {
        passFiles();
        host?.onRecovery(text || html);
      };
      if (pending) return recover();
      syncSelection?.(view);
      const document = view.dom.ownerDocument;
      const native = document.getSelection();
      const queued: PendingPaste = addWaiting(view, {
        selection: view.state.selection,
        since: [],
        target,
        text: field && field.textContent,
        shown: field && field.parentElement!.textContent,
        focused: document.activeElement,
        range: native?.rangeCount ? native.getRangeAt(0).cloneRange() : null,
        clipboard,
        recover,
      });
      pending = true;
      loadDeferredParts()
        .then(
          () => deferredParts()!.replayPaste(view, queued, syncSelection),
          () => {
            const changed = queued.since.some(({ docChanged, state }) => docChanged || !state.selection.eq(queued.selection));
            if (html || field || changed || !view.hasFocus || view.state.readOnly) return recover();
            // Plain text goes into the text as it is, if the person is still there.
            passFiles();
            view.dispatch(view.state.replaceSelection(text), { userEvent: "input.paste", scrollIntoView: true });
          },
        )
        .catch(recover)
        .finally(() => {
          pending = false;
          waiting.get(view)!.delete(queued);
        });
    };
    view.dom.addEventListener("focusin", preloadParts);
    view.dom.addEventListener("paste", paste, true);
    return {
      update(update) {
        for (const { since } of waiting.get(view) ?? []) since.push(update);
      },
      destroy() {
        view.dom.removeEventListener("focusin", preloadParts);
        view.dom.removeEventListener("paste", paste, true);
      },
    };
  });
