import type { BlockPreviewResult } from "@k2b/editor/markdown";
import { fadeScrollPadding } from "@k2b/editor/markdown/fade-scroll-margins";
import { ScrollArea, useLocale } from "@k2b/ui";
import { createEffect, type JSX, onMount, Show } from "solid-js";
import { isServer } from "solid-js/web";
import { notebookWorkspaceMessages } from "../../messages";
import { patchHead } from "../head/patch-head";
import { earlyInputScript, keepEarlyPlace, startEarlyInput, takeEarlyRows } from "./early-input";
import { EditorNotice } from "./editor-controls";
import { type EarlyView, earlyViewHtml, NOTE_PREVIEW_ID } from "./note-preview";

type Props = {
  noteId: string;
  view: EarlyView;
  /** The drawings of the note's blocks the view stands on, as the editor gets them. */
  blocks?: BlockPreviewResult["blocks"];
  mode: "rich" | "source";
  /** Nothing in the note changes by a press: its tasks stay as they are and its tags have no buttons. */
  readOnly: boolean;
  /** What stands under the title now (`noteHeadHtml`). */
  noteHead?: string | null;
  historyIncomplete: boolean;
  /** The note's symbol and cover, above its text as the editor shows them. */
  head?: JSX.Element;
  /** The editor could not load: says so above the text and tries again. */
  onRetry?: () => void;
  retrying?: boolean;
  /** Trying again did not help: the notice offers a fresh page in the retry's place. */
  onReload?: () => void;
};

/**
 * The note's first screens as the editor will show them, in the server HTML: the rows come from the editor's own drawing
 * (`early-view.ts`), so nothing moves when `NoteEditor` mounts and removes this element. A failed import keeps the view
 * and offers a retry, then a fresh page.
 */
export default function NotePreview(props: Props) {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  let view: HTMLDivElement | undefined;
  const servedView = props.view;
  const served = isServer ? null : takeEarlyRows(props.noteId);
  onMount(() => {
    startEarlyInput(NOTE_PREVIEW_ID);
    if (view) keepEarlyPlace(view);
  });
  // The rows are the server's string, so what the page learns while they stand is written into them.
  createEffect(() => {
    const html = props.noteHead;
    const head = html && view?.querySelector(".nb-head");
    if (head) patchHead(head, html);
  });
  return (
    <div
      ref={view}
      id={NOTE_PREVIEW_ID}
      data-mode={props.mode}
      data-readonly={props.readOnly ? "" : undefined}
      class="notebook-note-preview relative flex-1 min-w-0 flex flex-col overflow-hidden"
    >
      <div class="flex-1 min-w-0 flex flex-col overflow-hidden">
        {props.historyIncomplete && (
          <EditorNotice tone="warn" title={t().historyIncompleteTitle}>
            {t().historyIncompleteDetail}
          </EditorNotice>
        )}
        {/* k2b-ui gap: no v2 scroll area; the editor's scroller is the same v1 ScrollArea, so nothing moves when it mounts. */}
        <ScrollArea class="relative min-h-0 flex-1 cursor-text" style={{ "scroll-padding-block": fadeScrollPadding }}>
          {props.head}
          <div class="notebook-note-preview__scroller">
            <div class="notebook-note-preview__content">
              {props.mode === "source" && (
                <>
                  <div class="notebook-note-preview__number notebook-note-preview__spacer" aria-hidden="true">
                    {props.view.lastNumber}
                  </div>
                  <div class="notebook-note-preview__spacer" />
                </>
              )}
              <Show when={props.onRetry}>
                <div class="nb-editor-error" role="alert">
                  <span>{t().editorLoadFailed}</span>
                  <button
                    type="button"
                    aria-disabled={props.retrying}
                    aria-busy={props.retrying}
                    onClick={() => (props.onReload ?? props.onRetry)?.()}
                  >
                    {props.onReload ? t().reload : t().retry}
                  </button>
                </div>
              </Show>
              {served && props.view === servedView ? (
                served
              ) : (
                <div class="notebook-note-preview__rows" data-note={props.noteId} innerHTML={earlyViewHtml(props.view, props.blocks)} />
              )}
            </div>
          </div>
        </ScrollArea>
      </div>
      <script innerHTML={earlyInputScript(NOTE_PREVIEW_ID)} />
    </div>
  );
}
