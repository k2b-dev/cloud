import { Prec } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { asUndoStep, type EditorAction, type EditorHandle, Toolbar, ToolbarButton, type ToolbarCustom } from "@k2b/editor";
import { indentListItems, outdentListItems, setListKind } from "@k2b/editor/markdown";
import { type DateContext, dates } from "@k2b/stdlib";
import { type DictationSource, useLocale } from "@k2b/ui";
import { type InlineFormat, TableSizePicker, type TextEditorControls } from "@k2b/ui/text-editor";
import type { MenuEntry, MenuItem } from "@k2b/ui/v2";
import { createEffect, createSignal, type JSX, onCleanup, onMount, Show } from "solid-js";
import { editBlock } from "../../../lib/editor/writing";
import { isApple, shortcutLabel } from "../../../lib/shortcut-label";
import { notebookWorkspaceMessages } from "../../messages";
import { commentMessages } from "../comments/messages";
import type { SyncStateEventDetail } from "../detail/events";
import { PROPERTY_ADD_EVENT, type PropertyAddEventDetail } from "../head/head-events";
import { notePropertyMessages } from "../head/property-messages";
import { openAttachmentPicker } from "./AttachmentPicker";
import {
  type CaretFormat,
  insertCallout,
  insertCodeBlock,
  insertLink,
  insertNoteLink,
  insertTable,
  setHeadingLevel,
  startTagAtEnd,
  toggleHeadingLevel,
  toggleInlineMark,
  toggleQuote,
} from "./editor-actions";
import { InsertMenu, TextStyleMenu } from "./editor-controls";
import { CONNECT_SETTLE_MS } from "./sync-state";
import { headingNames, listNames, textStyleNames } from "./text-style-names";

type Props = {
  connected: boolean;
  /** Edits have not reached the server yet: after 2 s while connected the pill says "Saving …" until they have. */
  unsent?: boolean;
  /** The connection as the note reports it: without one the bar says so with the last save, and offers to reconnect. */
  sync?: { state: SyncStateEventDetail; dateConfig: DateContext; onReconnect: () => void };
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
  comments?: { open: number; onOpen: () => void; start?: (view: EditorView) => boolean };
  /** Live dictation into the note; without a source there is no microphone. */
  dictation?: DictationSource;
  /** The page half of the bar (Bearbeiten, Buch, people here, ⋯), after the writing tools. */
  page?: JSX.Element;
};

const LIST_KINDS = ["bullet", "ordered", "task"] as const;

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
  const view = () => props.editor.view();
  // A focused table cell takes inline formats; block formats would split its row, so they wait outside the table.
  const inCell = () => !!props.table?.tableActive();
  // The menu of a table comes right after the frame that shows the caret in the cell: laying out the bar with another
  // button takes longer than everything else a click into a cell does.
  const [tableMenu, setTableMenu] = createSignal(false);
  createEffect(() => {
    if (!inCell()) {
      setTableMenu(false);
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const frame = requestAnimationFrame(() => {
      timer = setTimeout(() => setTableMenu(true));
    });
    onCleanup(() => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    });
  });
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
  const list = (kind: (typeof LIST_KINDS)[number], icon: string, label: string, shortcut: string) =>
    action(
      kind,
      icon,
      label,
      (view) => {
        setListKind(kind)(view);
      },
      { shortcut, isActive: () => props.format.list === kind, isEnabled: () => !inCell() },
    );
  const listKind = () => LIST_KINDS.find((kind) => kind === props.format.list);
  /** What the caret's line is, in the words its tool has. */
  const style = () => {
    const { heading, quote, codeBlock } = props.format;
    const list = listKind();
    if (codeBlock) return t().codeBlock;
    if (heading) return headingNames(t())[heading]!;
    if (list) return listNames(t())[list];
    return quote ? t().quote : t().normalText;
  };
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

  // A try shows its progress until the connection is back or the try had its time, so the button never stays busy.
  const [reconnecting, setReconnecting] = createSignal(false);
  createEffect(() => {
    if (!reconnecting()) return;
    if (props.sync?.state.connected) return void setReconnecting(false);
    const timer = setTimeout(() => setReconnecting(false), CONNECT_SETTLE_MS);
    onCleanup(() => clearTimeout(timer));
  });
  /** Known once the note had its time to connect; before that the bar only says that it tries. */
  const offline = () => {
    const sync = props.sync;
    return showDisconnected() && sync && !sync.state.connected && !sync.state.ended ? sync : undefined;
  };
  const offlineText = (sync: NonNullable<Props["sync"]>) =>
    sync.state.lastSavedAt ? `${t().offline} · ${t().lastSaved} ${dates.formatTime(sync.state.lastSavedAt, sync.dateConfig)}` : t().offline;

  onMount(() => {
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
    onCleanup(() => clearTimeout(disconnectedTimer));
  });

  // The text style is a choice in a menu that leaves the focus in the note (editor-controls.tsx): a press or a tap opens
  // it and picks a style while the caret, the selection and a phone's keyboard stay, and the pill stays lifted over the
  // keyboard. Keys on its button still move the focus into it.
  const headingLevels = [0, 1, 2, 3] as const;
  const styleMenu: ToolbarCustom = {
    kind: "custom",
    id: "text-style",
    render: () => (
      <span class="nb-style">
        <TextStyleMenu
          title={t().textStyle}
          headingsDisabled={inCell() || props.format.codeBlock}
          actions={textActions()}
          current={style()}
          labels={textStyleNames(t())}
          choice={style() === headingNames(t())[props.format.heading] ? String(props.format.heading) : ""}
          onChoose={(value) => {
            if (inCell()) return;
            const level = headingLevels.find((one) => String(one) === value) ?? 0;
            const { heading, quote } = props.format;
            const list = listKind();
            void props.editor.run(
              action(`heading${level}`, "", "", (view) => {
                // normal text takes away what the line is, as the tool that set it does
                if (level || heading) return setHeadingLevel(view, level);
                if (list) setListKind(list)(view);
                else if (quote) toggleQuote(view);
              }),
            );
          }}
          options={headingLevels.map((level) => ({
            value: String(level),
            label: headingNames(t())[level]!,
            // macOS takes ⇧⌘3 for screenshots, so Mac users pick Heading 3 here.
            keys: level && !(level === 3 && isApple()) ? keys(`Mod-Shift-${level}`) : undefined,
          }))}
        />
      </span>
    ),
  };
  // Opened from "+" and the slash command; it has no button of its own in the bar.
  const tablePicker: ToolbarCustom = {
    kind: "custom",
    id: "table",
    render: () => (
      <TableSizePicker
        class="text-dimmed nb-picker-anchor"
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
  const ordered = () => list("ordered", "ti-list-numbers", t().numberedList, "Mod-Shift-7");
  const task = () => list("task", "ti-list-check", t().checklist, "Mod-Shift-9");
  // A cell takes no checklist, so there the menu of its table stands in this place and the bar keeps its width.
  const taskOrTable: ToolbarCustom = {
    kind: "custom",
    id: "task-or-table",
    render: () => (
      <Show when={props.table && inCell() && tableMenu()} fallback={<ToolbarButton editor={props.editor} action={task()} />}>
        {props.table?.TableMenu({ class: "text-dimmed", size: "xs", position: "top-right" })}
      </Show>
    ),
  };
  const bullet = () => list("bullet", "ti-list", t().bulletList, "Mod-Shift-8");
  const quote = () => action("quote", "ti-quote", t().quote, toggleQuote, { isActive: () => props.format.quote, ...outsideCell });
  const noteLink = () =>
    action("note-link", "ti-link", t().linkToNote, (view) => insertNoteLink(view, props.notebookId, locale()), {
      shortcut: "Mod-Alt-k",
      ...outsideCell,
    });
  const strike = () =>
    mark("strikethrough", "strike", "ti-strikethrough", t().strikethrough, "Mod-Shift-s", () => props.format.strikethrough);
  const highlight = () => mark("highlight", { marker: "==" }, "ti-highlight", t().highlight, "Mod-Shift-h", () => props.format.highlight);
  const code = () => mark("code", "code", "ti-code", t().inlineCode, "Mod-e", () => props.format.code);
  // Flat entries keep pointer focus and the software keyboard in CodeMirror, even when choosing a block action.
  const entries = (...actions: EditorAction[]): MenuItem[] =>
    actions.map((item) => ({
      label: item.label,
      icon: item.icon.replace(/^ti-/, ""),
      meta: item.shortcut ? keys(item.shortcut) : undefined,
      disabled: !props.editor.isEnabled(item),
      onClick: () => void props.editor.run(item),
    }));
  const textActions = (): MenuEntry[] => [
    { title: t().formatting, items: entries(code(), highlight(), strike()) },
    {
      title: t().blocks,
      items: entries(
        action("outdent", "ti-indent-decrease", t().outdentListItem, (view) => void outdentListItems(view), {
          shortcut: "Mod-[",
          isEnabled: () => props.format.outdent && !inCell(),
        }),
        action("indent", "ti-indent-increase", t().indentListItem, (view) => void indentListItems(view), {
          shortcut: "Mod-]",
          isEnabled: () => props.format.indent && !inCell(),
        }),
        action("block-up", "ti-arrow-up", t().blockUp, (view) => editBlock(view, -1), { shortcut: "Alt-ArrowUp", ...outsideCell }),
        action("block-down", "ti-arrow-down", t().blockDown, (view) => editBlock(view, 1), { shortcut: "Alt-ArrowDown", ...outsideCell }),
        action("block-copy", "ti-copy", t().blockCopy, (view) => editBlock(view, "duplicate"), { shortcut: "Mod-Shift-d", ...outsideCell }),
      ),
    },
    { title: t().history, items: entries(undo(), redo()) },
  ];
  const insertActions = (): MenuEntry[] => [
    ...entries(
      noteLink(),
      { ...link(), label: t().webLink, icon: "ti-world" },
      attach(),
      action("tag", "ti-hash", t().inlineTag, startTagAtEnd, outsideCell),
      action("property", "ti-list-details", notePropertyMessages.resolve([locale()]).t.property, () => {
        // Once the menu has given the focus back.
        requestAnimationFrame(() =>
          window.dispatchEvent(new CustomEvent<PropertyAddEventDetail>(PROPERTY_ADD_EVENT, { detail: {}, cancelable: true })),
        );
      }),
    ),
    { title: t().lists, items: entries(task(), bullet(), ordered()) },
    {
      title: t().blocks,
      items: entries(
        action("table-picker", "ti-table", t().table, () => queueMicrotask(() => openTablePicker()), outsideCell),
        action("code-block", "ti-code-plus", t().codeBlock, insertCodeBlock, outsideCell),
        quote(),
      ),
    },
    {
      title: t().callouts,
      items: entries(
        callout("note", "ti-chevron-right", t().note),
        callout("info", "ti-info-circle", t().info),
        callout("success", "ti-check", t().success),
        callout("warning", "ti-alert-circle", t().warning),
        callout("danger", "ti-alert-hexagon", t().danger),
      ),
    },
    ...(props.comments
      ? [
          {
            title: t().comments,
            items: [
              ...(props.comments?.start
                ? entries(
                    action(
                      "comment",
                      "ti-message-plus",
                      commentMessages.resolve([locale()]).t.comment,
                      (view) => void props.comments?.start?.(view),
                      { shortcut: "Mod-Alt-m", isEnabled: (state) => !state.selection.main.empty && !inCell() },
                    ),
                  )
                : []),
              ...entries(...commentsAction()),
            ],
          },
        ]
      : []),
  ];
  const insertMenu: ToolbarCustom = {
    kind: "custom",
    id: "insert",
    render: () => <InsertMenu label={t().moreInsert} items={insertActions()} />,
  };
  // The mounted size picker also serves the slash command. Its menu entry is the visible trigger.
  const tools = () => [
    styleMenu,
    bold(),
    italic(),
    code(),
    strike(),
    highlight(),
    noteLink(),
    taskOrTable,
    bullet(),
    quote(),
    tablePicker,
    insertMenu,
  ];
  return (
    // One bar over the bottom of the note (cloud-dev/notebooks-lesen v3, C; note.port.css): the writing tools, then the
    // page half the workspace hands in (Bearbeiten, Buch, people here, ⋯). On the phone the bar shows the page
    // half; while the note has focus, the writing tools stand above the keyboard instead, with "Fertig".
    <div class="notebooks-editor-toolbar nb-pillrow">
      <Toolbar
        editor={props.editor}
        label={t().formatting}
        class={`k2b-pill nb-pill nb-with-tools k2-floatbar k2-floatbar-plain${props.dictation ? " nb-with-dictation" : ""}`}
        toolsClass="notebooks-editor-toolbar__tools nb-pill-tools no-scrollbar min-w-0 overflow-x-auto"
        // the writing half (the tools and dictation) in one wrapper the phone hides while the page half shows
        mainClass="nb-pill-write"
        liftAboveKeyboard
        groups={[
          {
            label: t().formatting,
            class: "nb-pill-group",
            items: tools(),
          },
        ]}
        dictation={props.dictation ? { source: props.dictation } : undefined}
        end={
          <>
            {/* "Saved" is no word in the pill; only a problem shows, tinted, above the pill, so nothing moves. */}
            <Show when={showDisconnected()}>
              <span class="nb-pill-status">
                <i class="ti ti-wifi-off" aria-hidden="true" />
                <Show when={offline()} fallback={<span role="status">{t().reconnecting}</span>}>
                  {(sync) => (
                    <>
                      <span role="status" title={`${t().offlineTitle}. ${t().offlineDetail}`}>
                        {offlineText(sync())}
                      </span>
                      <button
                        type="button"
                        aria-disabled={reconnecting() ? "true" : undefined}
                        aria-busy={reconnecting() ? "true" : undefined}
                        onClick={() => {
                          if (reconnecting()) return;
                          setReconnecting(true);
                          sync().onReconnect();
                        }}
                      >
                        {t().reconnect}
                      </button>
                    </>
                  )}
                </Show>
              </span>
            </Show>
            <Show when={showSaving() && !showDisconnected()}>
              <span class="nb-pill-status" data-tone="quiet" role="status">
                {t().saving}
              </span>
            </Show>
            <button type="button" class="nb-done" onClick={() => view()?.contentDOM.blur()}>
              {t().doneWriting}
            </button>
            <span class="nb-sep" aria-hidden="true" />
            {props.page}
          </>
        }
      />
    </div>
  );
}
