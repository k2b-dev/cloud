import { Button, Menu, type MenuEntry } from "@k2b/ui/v2";
import { For, Show } from "solid-js";
import { useBrowserMessages } from "../browser-messages";

/** What a link takes while entries of the list are dragged over it. */
export type DropZone = {
  onDragOver?: (event: DragEvent) => void;
  onDragLeave?: (event: DragEvent & { currentTarget: HTMLElement }) => void;
  onDrop?: (event: DragEvent) => void;
  "data-drop-target"?: string;
};
/** A folder above the open one: a link, and a place to drop entries on. */
export type FolderLevel = { name: string; href: string; open: () => void; drop: () => DropZone };

export type FolderHeadProps = {
  /** The folder on screen, or its storage at the top. */
  title: string;
  /** The folders above, the storage first. */
  levels: readonly FolderLevel[];
  /** One level up; absent at the top of a storage and while a search runs. */
  up: { label: string; opening: boolean; open: () => void; drop: () => DropZone; onKeyDown: (event: KeyboardEvent) => void } | null;
  /** How many entries the folder holds, or how large the chosen files are. */
  count: string | null;
  search: { label: string; open: boolean; onToggle: () => void };
  /** The other view of the folder; absent while a search runs, which is always a list. */
  view: { label: string; icon: string; onSwitch: () => void } | null;
  /** Order, filter and everything done less often. */
  menu: readonly MenuEntry[];
  /** The order alone, for the phone, where the list has no column heads. */
  order: { label: string; items: readonly MenuEntry[] };
  add: { label: string; items: readonly MenuEntry[]; disabled: boolean };
  /** Choosing several, for the phone; a wide screen has it at the end of the column heads. `other` is its second word. */
  select: { label: string; other: string; disabled: boolean; onToggle: () => void };
};

/** More folders than these between the storage and the open folder fold into "…". */
const SHOWN_ABOVE = 2;

const plainClick = (event: MouseEvent) => event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

/**
 * The head of a folder (files-leicht v3): the way up, the path, then what the page does. On the phone the shell's bar
 * names the folder, so the head is one strip: the order on the left, the deeds on the right.
 */
export function FolderHead(props: FolderHeadProps) {
  const b = useBrowserMessages();
  const folded = () => props.levels.slice(1, Math.max(1, props.levels.length - SHOWN_ABOVE));
  const level = (item: FolderLevel, first: boolean) => (
    <li class="fh-level" classList={{ "fh-level--first": first && props.levels.length > 1 }}>
      <a
        href={item.href}
        title={item.name}
        // read when the event comes: the element outlives the folder it was drawn for
        onDragOver={(event) => item.drop().onDragOver?.(event)}
        onDragLeave={(event) => item.drop().onDragLeave?.(event)}
        onDrop={(event) => item.drop().onDrop?.(event)}
        data-drop-target={item.drop()["data-drop-target"]}
        onClick={(event) => {
          if (!plainClick(event)) return;
          event.preventDefault();
          item.open();
        }}
      >
        {item.name}
      </a>
      <i class="ti ti-chevron-right" aria-hidden="true" />
    </li>
  );
  return (
    <header class="fh filesv2-browser__header" data-port>
      <div class="fh-bar">
        <Show when={props.up}>
          {(up) => (
            <button
              type="button"
              class="fh-up filesv2-folder-path__target"
              aria-label={up().label}
              aria-keyshortcuts="Alt+ArrowUp Backspace"
              title={up().label}
              onDragOver={(event) => up().drop().onDragOver?.(event)}
              onDragLeave={(event) => up().drop().onDragLeave?.(event)}
              onDrop={(event) => up().drop().onDrop?.(event)}
              data-drop-target={up().drop()["data-drop-target"]}
              onClick={() => up().open()}
              onKeyDown={(event) => up().onKeyDown(event)}
            >
              <i class={up().opening ? "ti ti-loader-2 animate-spin" : "ti ti-arrow-up"} aria-hidden="true" />
            </button>
          )}
        </Show>
        <nav class="fh-path" aria-label={b().folderPath}>
          <ol>
            <For each={props.levels.slice(0, 1)}>{(item) => level(item, true)}</For>
            <Show when={folded().length}>
              <li class="fh-level fh-level--fold">
                <Menu
                  icon="dots"
                  label={b().foldersBetween}
                  items={folded().map((item) => ({ label: item.name, icon: "folder", onClick: item.open }))}
                />
                <i class="ti ti-chevron-right" aria-hidden="true" />
              </li>
            </Show>
            <For each={props.levels.slice(Math.max(1, props.levels.length - SHOWN_ABOVE))}>{(item) => level(item, false)}</For>
            <li class="fh-here" aria-current="page">
              <h1 title={props.title}>{props.title}</h1>
            </li>
          </ol>
        </nav>
        <div class="fh-order">
          <Menu variant="text" icon="selector" name={b().sort} items={props.order.items}>
            {props.order.label}
          </Menu>
        </div>
        <Show when={props.count}>
          {(count) => (
            <span class="fh-count" role="status">
              {count()}
            </span>
          )}
        </Show>
        <div class="fh-deeds">
          <Button
            variant="ghost"
            icon={props.search.open ? "x" : "search"}
            label={props.search.label}
            onClick={() => props.search.onToggle()}
          />
          <Show when={props.view}>
            {(view) => <Button variant="ghost" icon={view().icon} label={view().label} onClick={() => view().onSwitch()} />}
          </Show>
          <Menu items={props.menu} />
          <span class="fh-add">
            <Menu variant="primary" icon="plus" disabled={props.add.disabled} items={props.add.items}>
              {props.add.label}
            </Menu>
          </span>
          <span class="fh-add-tight">
            <Menu icon="plus" label={props.add.label} disabled={props.add.disabled} items={props.add.items} />
          </span>
          <span class="fh-select">
            <Button variant="text" disabled={props.select.disabled} onClick={() => props.select.onToggle()}>
              {props.select.label}
            </Button>
            {/* keeps the room of the longer word, so nothing beside it moves when the word changes */}
            <span class="fh-select-other" aria-hidden="true">
              {props.select.other}
            </span>
          </span>
        </div>
      </div>
    </header>
  );
}
