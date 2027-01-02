import type { EditorSelection } from "@codemirror/state";
import { type EditorView, ViewPlugin } from "@codemirror/view";
import { deferredParts, loadDeferredParts, preloadParts } from "./clipboard";
import type { TableHost } from "./table";
import { CELLS } from "./table-lines";

/** A paste that waits. Its selection moves along with every change in the text; `replayPaste` brings it in. */
export type PendingPaste = {
  selection: EditorSelection;
  /** False when somebody replaced the selected text, or the person selected something else. */
  valid: boolean;
  edited: boolean;
  replaying: boolean;
  restore?: EditorSelection;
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

/** Preload on focus and map a delayed paste through edits at its original target. */
export const clipboardLoading = (getHost: (view: EditorView) => TableHost | null, syncSelection?: (view: EditorView) => void) =>
  ViewPlugin.define((view) => {
    let pending: PendingPaste | undefined;
    const paste = (event: ClipboardEvent) => {
      const { clipboardData: data, target } = event;
      if (view.state.readOnly || deferredParts() || pending?.replaying || !data) return;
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
      const queued: PendingPaste = {
        selection: view.state.selection,
        valid: true,
        edited: false,
        replaying: false,
        target,
        text: field && field.textContent,
        shown: field && field.parentElement!.textContent,
        focused: document.activeElement,
        range: native?.rangeCount ? native.getRangeAt(0).cloneRange() : null,
        clipboard,
        recover,
      };
      pending = queued;
      loadDeferredParts()
        .then(
          () => deferredParts()!.replayPaste(view, queued, syncSelection),
          () => {
            if (html || field || queued.edited || !queued.valid || !view.hasFocus || view.state.readOnly) return recover();
            // Plain text goes into the text as it is, if the person is still there.
            passFiles();
            view.dispatch(view.state.replaceSelection(text), { userEvent: "input.paste", scrollIntoView: true });
          },
        )
        .catch(recover)
        .finally(() => {
          pending = undefined;
        });
    };
    view.dom.addEventListener("focusin", preloadParts);
    view.dom.addEventListener("paste", paste, true);
    return {
      update(update) {
        if (!pending) return;
        if (pending.replaying) {
          pending.restore = pending.restore?.map(update.changes, 1);
          return;
        }
        for (const tr of update.transactions) {
          if (tr.docChanged) {
            const { ranges } = pending.selection;
            tr.changes.iterChangedRanges((from, to) => {
              if (ranges.some((range) => from < range.to && to > range.from)) pending!.valid = false;
            });
            pending.selection = pending.selection.map(tr.changes, -1);
            pending.edited = true;
          } else if (tr.selection && !tr.state.selection.eq(pending.selection)) pending.valid = false;
        }
      },
      destroy() {
        view.dom.removeEventListener("focusin", preloadParts);
        view.dom.removeEventListener("paste", paste, true);
      },
    };
  });
