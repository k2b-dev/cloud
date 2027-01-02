import { AppWorkspace, ContextMenu, Dropdown, type DropdownItem, IconButton, useLocale } from "@k2b/ui";
import { createSignal, type JSX, onCleanup, onMount, Show } from "solid-js";
import type { SidebarNote } from "../../../../lib/sidebar-tree";
import { notebookWorkspaceMessages } from "../../messages";

/**
 * A note's title in a sidebar row, with its lock right after the text. `title` may run ahead of the saved one. A note
 * whose symbol is an emoji shows it first, in the place of the row's icon, which the row then leaves out.
 */
export function NoteRowLabel(props: { note: SidebarNote; title?: string; emoji?: string | null }) {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const title = () => (props.title ?? props.note.title) || t().untitled;
  // NavTree already fades the label. Only a separate symbol needs the text to end inside the label. What fades out reads
  // in full in the hint.
  return (
    <Show
      when={props.emoji || props.note.lockedAt}
      fallback={
        <span class="whitespace-nowrap" title={title()}>
          {title()}
        </span>
      }
    >
      <span class="flex min-w-0 items-center gap-1.5">
        <Show when={props.emoji}>
          <span class="nb-row-emoji" aria-hidden="true">
            {props.emoji}
          </span>
        </Show>
        <span class="k2b-truncate-fade" title={title()}>
          {title()}
        </span>
        <Show when={props.note.lockedAt}>
          <i class="ti ti-lock shrink-0 text-xs text-amber-500" role="img" aria-label={t().locked} title={t().locked} />
        </Show>
      </span>
    </Show>
  );
}

/**
 * The buttons of a sidebar note row: "+" for a note below it, where the reader may write in the tree, and ⋯. With a mouse
 * they show on hover, focus, and the open note, in a place that the title always leaves free. Without one only ⋯ shows,
 * and its menu has the same entry.
 */
export function NoteRowMenu(props: { note: SidebarNote; title?: string; items: DropdownItem[]; onAddSubnote?: () => void }) {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const title = () => (props.title ?? props.note.title) || t().untitled;
  const label = () => t().noteActions({ title: title() });
  let add: HTMLButtonElement | undefined;
  // The second press of a double click on "+" counts as part of the first. By then ⋯ may stand where "+" was, because the
  // row has a branch now, and the title of the new note may have the caret: the press opens nothing and takes no focus.
  const skipSecondPress = (event: Event) => {
    if (!(event instanceof MouseEvent) || event.detail <= 1) return;
    event.preventDefault();
    event.stopPropagation();
  };
  onMount(() => {
    const buttons = add?.closest(".k2b-app-workspace__sidebar-item-actions");
    for (const press of ["mousedown", "click"]) buttons?.addEventListener(press, skipSecondPress, true);
  });
  return (
    <AppWorkspace.SidebarItemActions visibility="hover">
      <Show when={props.onAddSubnote}>
        <IconButton
          ref={(button) => {
            add = button;
          }}
          size="xs"
          class="notebook-row-add"
          label={t().addSubnoteTo({ title: title() })}
          tooltip={t().addSubnote}
          // The row can be dragged. A press that moves a little is still a click on the button, and takes the focus.
          onMouseDown={(event) => {
            event.preventDefault();
            event.currentTarget.focus();
          }}
          onClick={() => props.onAddSubnote?.()}
        >
          <i class="ti ti-plus text-xs" />
        </IconButton>
      </Show>
      <Dropdown.Root position="bottom-right" width="12rem" items={props.items} lazy>
        <Dropdown.Trigger iconOnly label={label()} tooltip={label()} size="xs">
          <i class="ti ti-dots text-xs" />
        </Dropdown.Trigger>
      </Dropdown.Root>
    </AppWorkspace.SidebarItemActions>
  );
}

const ROW = "[data-k2b-nav-tree-id]";

/**
 * Opens the menu of the note row under the pointer, or of the focused row with the Context Menu key or Shift+F10. A
 * right-click outside a row keeps the browser's own menu.
 */
export function NoteRowsContextMenu(props: { menu: (noteId: string) => DropdownItem[]; children: JSX.Element }) {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const [noteId, setNoteId] = createSignal<string | null>(null);
  let wrapper: HTMLDivElement | undefined;
  onMount(() => {
    // Capture runs before the menu's own handler: it picks the row, and without one the event never reaches the menu.
    const target = (event: Event, element: EventTarget | null) => {
      const id = (element as Element | null)?.closest<HTMLElement>(ROW)?.dataset.k2bNavTreeId;
      if (id) setNoteId(id);
      else event.stopPropagation();
    };
    const fromPointer = (event: Event) => target(event, event.target);
    const fromKey = (event: KeyboardEvent) => {
      if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) target(event, document.activeElement);
    };
    wrapper?.addEventListener("contextmenu", fromPointer, true);
    wrapper?.addEventListener("keydown", fromKey, true);
    onCleanup(() => {
      wrapper?.removeEventListener("contextmenu", fromPointer, true);
      wrapper?.removeEventListener("keydown", fromKey, true);
    });
  });
  return (
    <div ref={wrapper} class="min-w-0">
      <ContextMenu items={noteId() ? props.menu(noteId()!) : []} tabIndex={-1} label={t().noteActionsLabel}>
        {props.children}
      </ContextMenu>
    </div>
  );
}
