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
      // Plain text needs nothing that is still loading, unless it holds a table or goes into several cells.
      if (
        !html &&
        !data.getData(CELLS) &&
        !data.files.length &&
        !/[\t|]/.test(text) &&
        !(field && (/[\r\n]/.test(text) || field.closest("[data-range]")))
      )
        return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const host = getHost(view);
      // Pictures alone need nothing that is still loading.
      if (data.files.length && !text && !html && host?.onDroppedImages) {
        const images = [...data.files].filter((file) => file.type.startsWith("image/"));
        if (images.length) host.onDroppedImages(images.length, images);
        return;
      }
      const recover = () => host?.onRecovery(text || html);
      if (pending) return recover();
      syncSelection?.(view);
      // The browser empties the clipboard of the event after it.
      const clipboard = new DataTransfer();
      for (const type of ["text/plain", "text/html", CELLS]) if (data.getData(type)) clipboard.setData(type, data.getData(type));
      for (const file of data.files) clipboard.items.add(file);
      const document = view.dom.ownerDocument;
      const native = document.getSelection();
      const queued: PendingPaste = {
        selection: view.state.selection,
        valid: true,
        edited: false,
        replaying: false,
        target,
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
            // Plain text goes into the text as it is, if the person is still there.
            queued.replaying = true;
            if (html || field || queued.edited || !queued.valid || !view.hasFocus) recover();
            else target!.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: clipboard }));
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
