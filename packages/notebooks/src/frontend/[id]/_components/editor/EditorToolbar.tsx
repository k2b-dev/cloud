import { Prec } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { asUndoStep, type EditorAction, type EditorHandle, Toolbar, type ToolbarCustom, type ToolbarMenu } from "@k2b/editor";
import { indentListItems, outdentListItems, setListKind } from "@k2b/editor/markdown";
import { type DictationSource, type DropdownChoice, type DropdownItem, useLocale } from "@k2b/ui";
import { type InlineFormat, TableSizePicker, type TextEditorControls } from "@k2b/ui/text-editor";
import { children, createEffect, createSignal, type JSX, onCleanup, onMount, Show } from "solid-js";
import { editBlock } from "../../../lib/editor/writing";
import { ariaShortcut, isApple, shortcutLabel } from "../../../lib/shortcut-label";
import { notebookWorkspaceMessages } from "../../messages";
import { commentMessages } from "../comments/messages";
import { DETAIL_PANEL_STATE_EVENT } from "../detail/events";
import { openAttachmentPicker } from "./AttachmentPicker";
import {
  type CaretFormat,
  insertCallout,
  insertCodeBlock,
  insertLink,
  insertNoteLink,
  insertTable,
  setHeadingLevel,
  toggleHeadingLevel,
  toggleInlineMark,
} from "./editor-actions";
import { PillCommentsButton, TextStyleMenu } from "./editor-controls";

type Props = {
  connected: boolean;
  /** Edits have not reached the server yet: after 2 s while connected the pill says "Saving …" until they have. */
  unsent?: boolean;
  /** The note's shared editor state; the toolbar formats its view. */
  editor: EditorHandle;
  notebookId: string;
  noteId: string;
  /** Formats at the caret: pressed toggles, the text style, and whether Indent and Outdent apply. */
  format: CaretFormat;
  onUndo: () => void;
  onRedo: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
  onTablePickerReady?: (open: () => void) => void;
  /** The shared editor's table controls: inline formats apply to a focused cell, and its menu edits the table. */
  table?: TextEditorControls;
  /** The note's open comments: the button shows their number and opens them. */
  comments?: { open: number; onOpen: () => void };
  /** Live dictation into the note; without a source there is no microphone. */
  dictation?: DictationSource;
  /** The page half of the pill (views, people here, Details, ⋯), after the writing tools. */
  page?: JSX.Element;
  /**
   * The phone's round button beside the pill, which opens the rest as a sheet; it is handed the writing tools that
   * sheet offers ("Schreiben"), made here, where the note's formats and actions are.
   */
  sheet?: (writing: () => DropdownItem[]) => JSX.Element;
};

/**
 * The scroller's scroll padding beside the floating pills: the caret keeps clear of the fades and of the pills at the
 * bottom edge (`--notebook-pill-room`, set on `.notebook-editor-frame[data-notebook-pills]`).
 */
/** How long edits stay unsent before the pill says "Saving …"; a normal save is quicker and shows nothing. */
export const SAVING_SHOWS_AFTER_MS = 2_000;

export const pillScrollPadding = "var(--scroll-fade-top, 0px) calc(var(--scroll-fade-bottom, 0px) + var(--notebook-pill-room, 0px))";

/** Formatting shortcuts; headings match the physical digit keys like the @k2b/ui MarkdownEditor and the list keys. */
export function formattingKeymap(opts: { notebookId: string }) {
  const command = (run: (view: EditorView) => void | Promise<void>) => (view: EditorView) => {
    void asUndoStep(view, () => run(view));
    return true;
  };
  return Prec.high([
    EditorView.domEventHandlers({
      keydown(event, view) {
        if (
          !event.shiftKey ||
          event.altKey ||
          event.isComposing ||
          !(isApple() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)
        )
          return false;
        const level = event.code === "Digit1" ? 1 : event.code === "Digit2" ? 2 : event.code === "Digit3" ? 3 : null;
        if (!level) return false;
        void asUndoStep(view, () => toggleHeadingLevel(view, level));
        event.preventDefault();
        return true;
      },
    }),
    keymap.of([
      { key: "Alt-ArrowUp", run: command((view) => editBlock(view, -1)) },
      { key: "Alt-ArrowDown", run: command((view) => editBlock(view, 1)) },
      { key: "Mod-Shift-d", run: command((view) => editBlock(view, "duplicate")) },
      { key: "Mod-b", run: command((view) => toggleInlineMark(view, "bold")) },
      { key: "Mod-i", run: command((view) => toggleInlineMark(view, "italic")) },
      { key: "Mod-Shift-s", run: command((view) => toggleInlineMark(view, "strikethrough")) },
      { key: "Mod-Shift-h", run: command((view) => toggleInlineMark(view, "highlight")) },
      { key: "Mod-e", run: command((view) => toggleInlineMark(view, "code")) },
      { key: "Mod-k", run: command((view) => insertLink(view)) },
      { key: "Mod-Alt-k", run: command((view) => insertNoteLink(view, opts.notebookId)) },
    ]),
  ]);
}

export default function EditorToolbar(props: Props) {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const keys = (spec: string) => shortcutLabel(spec, locale());
  // The page half and the round button come from the workspace once; resolving them here keeps one of each.
  const page = children(() => props.page);
  const view = () => props.editor.view();
  // A focused table cell takes inline formats; block formats would split its row, so they wait outside the table.
  const inCell = () => !!props.table?.tableActive();
  let openTablePicker = () => {};
  const action = (
    id: string,
    icon: string,
    label: string,
    run: (view: EditorView) => void | Promise<void>,
    extra: Partial<EditorAction> = {},
  ): EditorAction => ({ id, icon, label, run, ...extra });
  // Every action is one undo step and leaves focus in the note, also after a picker closes (`editor.run`).
  const mark = (
    name: Parameters<typeof toggleInlineMark>[1],
    cell: InlineFormat | undefined,
    icon: string,
    label: string,
    shortcut: string,
    pressed?: () => boolean,
  ) =>
    action(
      name,
      icon,
      label,
      (view) => {
        if (!cell || !props.table?.formatCell(cell)) toggleInlineMark(view, name);
      },
      { shortcut, isActive: pressed },
    );
  const list = (kind: "bullet" | "ordered" | "task", icon: string, label: string, shortcut: string) =>
    action(
      kind,
      icon,
      label,
      (view) => {
        setListKind(kind)(view);
      },
      { shortcut, isActive: () => props.format.list === kind, isEnabled: () => !inCell() },
    );
  const style = () => (props.format.heading ? `H${props.format.heading}` : t().normalText);
  const styleLabels = () => [t().normalText, "H1", "H2", "H3", "H4", "H5", "H6"];
  const [coarsePointer, setCoarsePointer] = createSignal(false);
  const [showDisconnected, setShowDisconnected] = createSignal(false);
  let disconnectedTimer: ReturnType<typeof setTimeout> | undefined;

  createEffect(() => {
    clearTimeout(disconnectedTimer);
    if (props.connected) {
      setShowDisconnected(false);
      return;
    }
    disconnectedTimer = setTimeout(() => setShowDisconnected(true), 1_000);
  });
  // A quiet "Saving …" only when edits stay on their way for a while: a normal save never shows a word.
  const [showSaving, setShowSaving] = createSignal(false);
  createEffect(() => {
    if (!props.connected || !props.unsent) {
      setShowSaving(false);
      return;
    }
    const timer = setTimeout(() => setShowSaving(true), SAVING_SHOWS_AFTER_MS);
    onCleanup(() => clearTimeout(timer));
  });

  // The pill's width decides which tools it shows: the open details make the note narrower, a phone shows the bar
  // above the keyboard. Only the browser draws the toolbar, so this never differs from a server picture.
  const [detailsOpen, setDetailsOpen] = createSignal(false);
  const [phone, setPhone] = createSignal(false);
  const layout = () => (phone() ? "phone" : detailsOpen() ? "compact" : "full");

  onMount(() => {
    const coarse = window.matchMedia("(pointer: coarse)");
    const narrow = window.matchMedia("(max-width: 37.5rem)");
    setCoarsePointer(coarse.matches);
    setPhone(narrow.matches);
    setDetailsOpen(!!document.querySelector(".notebook-document-surface[data-detail-open]"));
    // On the phone the pill shows only while the note or the pill holds the focus. A menu of the pill that closes by its
    // keys (Escape, or Enter on a style) lets go of the focus before it hands it back to its button: from a key in it
    // until the frame after, the pill holds still, so the button is there to take the focus.
    const holdPill = (event: Event) => {
      if (!(event.target instanceof Element) || !event.target.closest(".k2-menu")) return;
      if (event instanceof FocusEvent && event.relatedTarget) return;
      const pill = event.target.closest<HTMLElement>(".nb-pill");
      if (!pill) return;
      pill.dataset.holding = "";
      requestAnimationFrame(() => requestAnimationFrame(() => delete pill.dataset.holding));
    };
    document.addEventListener("keydown", holdPill, true);
    document.addEventListener("focusout", holdPill, true);
    onCleanup(() => {
      document.removeEventListener("keydown", holdPill, true);
      document.removeEventListener("focusout", holdPill, true);
    });
    const pointerChanged = () => setCoarsePointer(coarse.matches);
    const widthChanged = () => setPhone(narrow.matches);
    const detailsChanged = (event: Event) => setDetailsOpen((event as CustomEvent<{ isOpen: boolean }>).detail.isOpen);
    coarse.addEventListener("change", pointerChanged);
    narrow.addEventListener("change", widthChanged);
    window.addEventListener(DETAIL_PANEL_STATE_EVENT, detailsChanged);
    onCleanup(() => {
      clearTimeout(disconnectedTimer);
      coarse.removeEventListener("change", pointerChanged);
      narrow.removeEventListener("change", widthChanged);
      window.removeEventListener(DETAIL_PANEL_STATE_EVENT, detailsChanged);
    });
  });

  // The text style is a choice in a menu that leaves the focus in the note (editor-controls.tsx): a press or a tap opens
  // it and picks a style while the caret, the selection and a phone's keyboard stay, and the pill stays lifted over the
  // keyboard. Keys on its button still move the focus into it.
  const headingLevels = [0, 1, 2, 3] as const;
  const styleMenu: ToolbarCustom = {
    kind: "custom",
    id: "text-style",
    render: () => (
      <Show
        when={inCell()}
        fallback={
          <TextStyleMenu
            title={t().textStyle}
            current={style()}
            labels={styleLabels()}
            choice={String(props.format.heading)}
            onChoose={(value) => {
              const level = headingLevels.find((one) => String(one) === value) ?? 0;
              void props.editor.run(action(`heading${level}`, "", "", (view) => setHeadingLevel(view, level)));
            }}
            options={headingLevels.map((level) => ({
              value: String(level),
              label: level === 0 ? t().normalText : level === 1 ? t().heading1 : level === 2 ? t().heading2 : t().heading3,
              // macOS takes ⇧⌘3 for screenshots, so Mac users pick Heading 3 here.
              keys: level && !(level === 3 && isApple()) ? keys(`Mod-Shift-${level}`) : undefined,
            }))}
          />
        }
      >
        {props.table?.TableMenu({ class: "text-dimmed", size: "xs", position: "top-left", text: t().table })}
      </Show>
    ),
  };
  // Inserts a table; in a focused cell the same place opens the shared cell menu, as a sheet on phones.
  const tablePicker: ToolbarCustom = {
    kind: "custom",
    id: "table",
    render: () => (
      <Show
        when={props.table && inCell()}
        fallback={
          <TableSizePicker
            class="text-dimmed"
            size="xs"
            onReady={(open) => {
              openTablePicker = open;
              props.onTablePickerReady?.(open);
            }}
            maxRows={50}
            maxColumns={20}
            disabled={view()?.state.readOnly}
            onPick={({ rows, columns }) =>
              void props.editor.run(
                action("insert-table", "", "", (view) => {
                  if (!view.state.readOnly) return insertTable(view, { rows, cols: columns }, locale());
                }),
              )
            }
          />
        }
      >
        {props.table?.TableMenu({ class: "text-dimmed", size: "xs", position: "top-right" })}
      </Show>
    ),
  };
  const outsideCell = { isEnabled: () => !inCell() };
  const callout = (kind: Parameters<typeof insertCallout>[1], icon: string, label: string) =>
    action(`callout-${kind}`, icon, label, (view) => insertCallout(view, kind), outsideCell);
  const undo = () =>
    action("undo", "ti-arrow-back-up", t().undo, props.onUndo, { shortcut: "Mod-z", isEnabled: () => props.canUndo !== false });
  const redo = () =>
    action("redo", "ti-arrow-forward-up", t().redo, props.onRedo, { shortcut: "Mod-Shift-z", isEnabled: () => props.canRedo !== false });
  const bold = () => mark("bold", "bold", "ti-bold", t().bold, "Mod-b", () => props.format.bold);
  const italic = () => mark("italic", "italic", "ti-italic", t().italic, "Mod-i", () => props.format.italic);
  const link = () =>
    action(
      "link",
      "ti-link",
      t().link,
      (view) => {
        if (!props.table?.formatCell("link")) return insertLink(view, locale());
      },
      { shortcut: "Mod-k" },
    );
  const attach = () => action("attach", "ti-paperclip", t().attachFile, () => openAttachmentPicker(props.notebookId, locale()));
  const commentsAction = () =>
    props.comments
      ? [
          action(
            "comments",
            "ti-message-circle",
            commentMessages.resolve([locale()]).t.commentsButton({ count: props.comments.open }),
            () => props.comments?.onOpen(),
          ),
        ]
      : [];
  // Touch screens have no Tab key, so the numbered list, Outdent and Indent stand in the pill there; elsewhere in "⋮".
  const touchLists = () => [
    list("ordered", "ti-list-numbers", t().numberedList, "Mod-Shift-7"),
    action("outdent", "ti-indent-decrease", t().outdentListItem, (view) => void outdentListItems(view), {
      shortcut: "Mod-[",
      isEnabled: () => props.format.outdent && !inCell(),
    }),
    action("indent", "ti-indent-increase", t().indentListItem, (view) => void indentListItems(view), {
      shortcut: "Mod-]",
      isEnabled: () => props.format.indent && !inCell(),
    }),
  ];
  // The pill shows the frequent tools (cloud-dev/notebooks-editor-pill v1); the rest, and on a narrow pill also the
  // rarer of those, stand in its "⋮" with their shortcuts, Undo and Redo first.
  const more = (): ToolbarMenu => ({
    kind: "menu",
    id: "more",
    icon: "ti-dots-vertical",
    label: t().moreInsert,
    position: "top-right",
    width: "min(21rem, 94vw)",
    sections: [
      { label: t().history, actions: [undo(), redo()] },
      {
        label: t().textStyle,
        actions: [
          mark("strikethrough", "strike", "ti-strikethrough", t().strikethrough, "Mod-Shift-s", () => props.format.strikethrough),
          mark("highlight", { marker: "==" }, "ti-highlight", t().highlight, "Mod-Shift-h", () => props.format.highlight),
          mark("code", "code", "ti-code", t().inlineCode, "Mod-e"),
        ],
      },
      {
        label: t().lists,
        actions: [
          ...(layout() === "full" ? [] : [list("bullet", "ti-list", t().bulletList, "Mod-Shift-8")]),
          ...(coarsePointer() ? [] : touchLists()),
        ],
      },
      {
        label: t().insertContent,
        actions: [
          action("note-link", "ti-file-symlink", t().linkToNote, (view) => insertNoteLink(view, props.notebookId, locale()), {
            shortcut: "Mod-Alt-k",
            ...outsideCell,
          }),
          ...(layout() === "full" ? [] : [attach()]),
          action("table-picker", "ti-table", t().table, () => queueMicrotask(() => openTablePicker()), outsideCell),
          action("code-block", "ti-code-plus", t().codeBlock, insertCodeBlock, outsideCell),
          ...(layout() === "full" ? [] : commentsAction()),
        ],
      },
      {
        label: t().arrange,
        actions: [
          action("block-up", "ti-arrow-up", t().blockUp, (view) => editBlock(view, -1), { shortcut: "Alt-ArrowUp", ...outsideCell }),
          action("block-down", "ti-arrow-down", t().blockDown, (view) => editBlock(view, 1), { shortcut: "Alt-ArrowDown", ...outsideCell }),
          action("block-copy", "ti-copy", t().blockCopy, (view) => editBlock(view, "duplicate"), {
            shortcut: "Mod-Shift-d",
            ...outsideCell,
          }),
        ],
      },
      {
        label: t().blocks,
        actions: [
          callout("note", "ti-chevron-right", t().note),
          callout("info", "ti-info-circle", t().info),
          callout("success", "ti-check", t().success),
          callout("warning", "ti-alert-circle", t().warning),
          callout("danger", "ti-alert-hexagon", t().danger),
        ],
      },
    ],
  });
  // The open comments as the pill's last tool: their number, and ⌘⌥M writes a new one.
  const commentsButton: ToolbarCustom = {
    kind: "custom",
    id: "comments",
    render: () => (
      <Show when={props.comments}>
        {(comments) => (
          <PillCommentsButton
            label={commentMessages.resolve([locale()]).t.commentsButton({ count: comments().open })}
            tip={commentMessages.resolve([locale()]).t.commentsShortcut}
            keys={ariaShortcut("Mod-Alt-m")}
            open={comments().open}
            onOpen={() => comments().onOpen()}
          />
        )}
      </Show>
    ),
  };
  // The writing tools of the phone's sheet (cloud-dev/notebooks-editor-pill v1, `.sheet2` "Schreiben"): the pill's frequent
  // ones as one row of symbols, each pressed as in the pill; each is one undo step and puts the caret back in the note.
  const writing = (): DropdownItem[] => {
    const tool = { class: "nb-sheet-tool" };
    const pressed = (label: string, icon: string, checked: () => boolean, run: EditorAction): DropdownChoice => ({
      ...tool,
      choice: "checkbox",
      label,
      icon: `ti ${icon}`,
      checked,
      action: () => void props.editor.run(run),
    });
    return [
      {
        sectionLabel: t().writingTools,
        layout: "row",
        items: [
          pressed(t().heading2, "ti-typography", () => props.format.heading === 2, {
            ...action("heading2", "ti-typography", t().heading2, (view) => toggleHeadingLevel(view, 2)),
            ...outsideCell,
          }),
          pressed(t().bold, "ti-bold", () => !!props.format.bold, bold()),
          pressed(t().italic, "ti-italic", () => !!props.format.italic, italic()),
          { ...tool, label: t().link, icon: "ti ti-link", action: () => void props.editor.run(link()) },
          pressed(
            t().checklist,
            "ti-list-check",
            () => props.format.list === "task",
            list("task", "ti-checkbox", t().checklist, "Mod-Shift-9"),
          ),
          {
            ...tool,
            label: t().table,
            icon: "ti ti-table",
            disabled: inCell(),
            action: () =>
              void props.editor.run(
                action("insert-table", "", "", (view) => {
                  if (!view.state.readOnly) return insertTable(view, { rows: 3, cols: 3 }, locale());
                }),
              ),
          },
        ],
      },
    ];
  };
  const sheet = children(() => props.sheet?.(writing));
  // Which tools the pill shows: all frequent ones over a wide note, fewer beside the open details, and on the phone the
  // bar above the keyboard. The table picker always stays, because the slash menu opens it.
  const tools = () => {
    const now = layout();
    return [
      styleMenu,
      bold(),
      italic(),
      link(),
      ...(now === "full" ? [list("bullet", "ti-list", t().bulletList, "Mod-Shift-8")] : []),
      list("task", "ti-checkbox", t().checklist, "Mod-Shift-9"),
      ...(coarsePointer() ? touchLists() : []),
      tablePicker,
      ...(now === "full" ? [attach(), commentsButton] : []),
      more(),
    ];
  };

  return (
    // One pill over the bottom of the note (cloud-dev/notebooks-editor-pill v1, note.port.css): the writing tools, then
    // the page half the workspace hands in (views, people here, Details, ⋯). On the phone the pill stands above the
    // keyboard only while the note has focus, with "Fertig"; the round button beside it opens the rest as a sheet.
    <div class="notebooks-editor-toolbar nb-pillrow">
      {/* The round button comes first: while it has focus, the pill stays hidden on a phone (note.port.css). */}
      {sheet()}
      <Toolbar
        editor={props.editor}
        label={t().formatting}
        class="k2b-pill nb-pill k2-floatbar k2-floatbar-plain k2-floatbar-dock"
        toolsClass="notebooks-editor-toolbar__tools nb-pill-tools no-scrollbar min-w-0 overflow-x-auto"
        liftAboveKeyboard
        groups={[
          // Touch screens have no undo keys, so Undo and Redo lead the pill there (app.css hides them elsewhere).
          {
            label: t().history,
            class: "notebooks-editor-toolbar__history shrink-0",
            separatorClass: "notebooks-editor-toolbar__history-separator",
            items: [undo(), redo()],
          },
          { label: t().formatting, class: "nb-pill-group", items: tools() },
        ]}
        dictation={props.dictation ? { source: props.dictation } : undefined}
        end={
          <>
            {/* "Saved" is no word in the pill; only a problem shows, tinted, above the pill, so nothing moves. */}
            <Show when={showDisconnected()}>
              <span class="nb-pill-status" role="status">
                <i class="ti ti-wifi-off" aria-hidden="true" />
                {t().reconnecting}
              </span>
            </Show>
            <Show when={showSaving() && !showDisconnected()}>
              <span class="nb-pill-status" data-tone="quiet" role="status">
                {t().saving}
              </span>
            </Show>
            <Show when={page()}>
              <span class="nb-sep" aria-hidden="true" />
              {page()}
            </Show>
            <button type="button" class="nb-done" onClick={() => view()?.contentDOM.blur()}>
              {t().doneWriting}
            </button>
          </>
        }
      />
    </div>
  );
}
