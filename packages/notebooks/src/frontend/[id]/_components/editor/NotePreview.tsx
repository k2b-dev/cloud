import { fadeScrollPadding } from "@k2b/editor/markdown/fade-scroll-margins";
import { notebookChartFrameHtml } from "@k2b/editor/markdown/lib/chart-blocks";
import { highlight } from "@k2b/stdlib";
import { personColor, ScrollArea, useLocale } from "@k2b/ui";
import { type JSX, Show } from "solid-js";
import type { AnnotationProjection } from "../../../../lib/annotation-contracts";
import { queryBlockMessages } from "../../../lib/editor/query-block-messages";
import { changesBetween } from "../../../lib/yjs/lazy-collab";
import { notebookWorkspaceMessages } from "../../messages";
import { commentMessages } from "../comments/messages";
import { TITLE_LINE } from "../title-meta";
import { EditorNotice } from "./editor-controls";
import {
  NOTE_PREVIEW_BUDGET,
  NOTE_PREVIEW_ID,
  type NotePreviewLine,
  type NotePreviewMark,
  type NotePreviewPart,
  notePreviewChart,
  notePreviewLines,
} from "./note-preview";

type Props = {
  text: string;
  mode: "rich" | "source";
  historyIncomplete: boolean;
  /** The note's comments: their open passages show as the editor will show them, so nothing changes when it mounts. */
  annotations?: AnnotationProjection | null;
  /** The reader's user ID, whose own comments read as "you". */
  me?: string;
  /** The note's symbol and cover, above its text as the editor shows them. */
  head?: JSX.Element;
  /** The editor could not load: says so above the text and tries again. */
  onRetry?: () => void;
  retrying?: boolean;
  /** The quiet line under the title (`titleMetaHtml`), as the editor draws it under a title line. */
  titleMeta?: string | null;
  /** Trying again did not help: the notice offers a fresh page in the retry's place. */
  onReload?: () => void;
};

/** The open comments' passages in the preview's text, moved by any edit saved after the comments were read. */
const previewMarks = (projection: AnnotationProjection | null | undefined, text: string, me: string | undefined, locale: string) => {
  if (!projection?.items.length) return [];
  const t = commentMessages.resolve([locale]).t;
  const normalized = text.replace(/\r\n?/g, "\n");
  const changes = projection.text === normalized ? null : changesBetween(projection.text, normalized);
  const map = (pos: number, assoc: 1 | -1) => (changes ? changes.mapPos(Math.min(pos, changes.length), assoc) : pos);
  return projection.items
    .filter((item) => item.state === "open")
    .map((item): NotePreviewMark => {
      const from = map(item.from, 1);
      const to = item.orphan ? from : Math.max(from, map(item.to, -1));
      const name = item.author.kind === "user" && item.author.id === me ? t.you : item.author.name;
      const orphan = item.orphan || to <= from;
      return {
        id: item.id,
        from,
        to,
        color: personColor(item.author.name),
        orphan,
        label: orphan ? t.deletedPassage({ name }) : t.commentedBy({ names: name }),
      };
    });
};

const PreviewPart = (props: { part: NotePreviewPart }) =>
  typeof props.part === "string" ? (
    props.part
  ) : (
    <span class={props.part.className} {...props.part.attributes}>
      {props.part.children.map((part) => (
        <PreviewPart part={part} />
      ))}
    </span>
  );

/** CodeMirror draws an empty line as a `<br>`, which gives it the line height. */
const PreviewLine = (props: { line: NotePreviewLine; class?: string }) => (
  <div class={props.class ? `notebook-note-preview__line ${props.class}` : "notebook-note-preview__line"}>
    {props.line.parts.length ? props.line.parts.map((part) => <PreviewPart part={part} />) : <br />}
  </div>
);

/**
 * The note's first lines as the editor will show them, in the server HTML: the
 * same wrappers, column and type, so nothing moves when `NoteEditor` mounts and
 * removes this element. A failed import keeps the preview and offers a retry, then a fresh page.
 */
export default function NotePreview(props: Props) {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const lines = notePreviewLines(
    props.text,
    props.mode,
    NOTE_PREVIEW_BUDGET,
    previewMarks(props.annotations, props.text, props.me, locale()),
  );
  const chart = props.mode === "rich" ? notePreviewChart(props.text, lines, locale()) : null;
  const blocks = () => queryBlockMessages.resolve([locale()]).t;
  // CodeMirror sizes the gutter with a hidden spacer for the note's last line number, which can lie past the preview.
  const lastNumber = "9".repeat(String((props.text.match(/\r\n?|\n/g)?.length ?? 0) + 1).length);
  // the formatted text only: Markdown shows the note's source as it is
  const titled = props.mode === "rich" && TITLE_LINE.test(props.text.split(/\r\n?|\n/, 1)[0] ?? "");
  const blankAfterTitle = titled && !!props.titleMeta && (props.text.split(/\r\n?|\n/, 2)[1] ?? "x").trim() === "";
  const lineClass = (index: number) =>
    index === 0 && titled ? "nb-title-line" : index === 1 && blankAfterTitle ? "nb-title-gap" : undefined;
  return (
    <div id={NOTE_PREVIEW_ID} data-mode={props.mode} class="relative flex-1 min-w-0 flex flex-col overflow-hidden">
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
                    {lastNumber}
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
              {lines.map((line, index) => {
                // the title line and the quiet line under it, as the editor draws them (title-line.ts)
                const title = index === 0 && titled;
                return props.mode === "source" ? (
                  <>
                    <div class="notebook-note-preview__number" aria-hidden="true">
                      {index + 1}
                    </div>
                    <PreviewLine line={line} />
                  </>
                ) : (
                  <>
                    <PreviewLine line={line} class={lineClass(index)} />
                    {title && props.titleMeta && (
                      <div class="nb-title-meta-block" data-blank-after={blankAfterTitle ? "" : undefined} innerHTML={props.titleMeta} />
                    )}
                  </>
                );
              })}
              {chart && (
                // The editor's chart widget while its drawing loads (query-blocks.tsx), inert until the editor runs.
                <div class="cm-query-block-widget" role="group" aria-label={blocks().chart} inert>
                  <div
                    class="cm-query-block-preview notebook-book-content"
                    innerHTML={notebookChartFrameHtml(
                      chart,
                      `<p class="notebook-book-chart__status text-sm text-dimmed" role="status">${highlight.escape(blocks().loading)}</p>`,
                    )}
                  />
                </div>
              )}
            </div>
          </div>
        </ScrollArea>
      </div>
    </div>
  );
}
