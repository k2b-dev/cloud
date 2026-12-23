import { Button, Checkbox, type CollectionSelection, FileTypeIcon, Format, IconButton, MatchText } from "@k2b/ui";
import { createMemo, For, type JSX, Show } from "solid-js";

export type RowAttributes = JSX.HTMLAttributes<HTMLDivElement> & { [key: `data-${string}`]: string | undefined };

import type { FileEntry } from "../contracts";
import FileThumbnail from "./FileThumbnail";

export type FileRow = FileEntry & {
  /** Search matches: code point ranges into the path below the searched folder. */
  highlight?: readonly (readonly [number, number])[];
  /** A new file still being made, such as a merged PDF: its progress or failure in place, with its own commands. */
  operation?: FileOperationView;
  /** Shown instead of the date for a file this page made a moment ago, such as "Just created". */
  fresh?: string;
};
export type FileOperationView = {
  state: "running" | "failed";
  text: string;
  actions: readonly { label: string; onClick: () => void }[];
};

/** A search hit's name and folder below the searched folder, each with the matches inside it. */
export function hitParts(path: string, base: string, ranges: FileRow["highlight"] = []) {
  const relative = Array.from(base ? path.slice(base.length + 1) : path);
  const slash = relative.lastIndexOf("/");
  const within = (start: number, end: number) =>
    ranges
      .map(([from, to]): [number, number] => [Math.max(from, start) - start, Math.min(to, end) - start])
      .filter(([from, to]) => to > from);
  return {
    name: relative.slice(slash + 1).join(""),
    nameRanges: within(slash + 1, relative.length),
    folder: slash < 0 ? "" : relative.slice(0, slash).join(""),
    folderRanges: slash < 0 ? [] : within(0, slash),
  };
}
export type VirtualRow = {
  key: "trash";
  label: string;
  icon: string;
  onClick: () => void;
};
export default function FileList(props: {
  baseId: string;
  rows: readonly FileRow[];
  selection: CollectionSelection;
  label: string;
  /** Search hits show their matches and their folder below this searched folder. */
  pathBase?: string | null;
  /** The quiet text beside a hit directly in the searched folder, such as that folder's name. */
  hereLabel?: string;
  showModified: boolean;
  /** The request timezone shared with the inspector and history. */
  timeZone?: string;
  /** Folder currently being opened; its icon becomes a spinner instead of a separate loader. */
  opening?: string | null;
  /** Checkboxes are shown only while the user is selecting. */
  selecting?: boolean;
  /** The link to the trash at a storage root is not a selectable file. */
  after?: readonly VirtualRow[];
  /** Host attributes per row, for example drag-and-drop handlers and the attributes their styling reads. */
  rowProps?: (row: FileRow) => RowAttributes;
  messages: {
    name: string;
    size: string;
    modified: string;
    details: (name: string) => string;
    select: (name: string) => string;
  };
  /** Current order; clicking a column header asks the host to sort by it. */
  sort?: { key: "name" | "modified" | "size" | "type"; direction: "asc" | "desc" };
  onSort?: (key: "name" | "modified" | "size") => void;
  onOpen: (row: FileRow) => void;
  onDetails: (row: FileRow) => void;
  onContextMenu?: (row: FileRow) => void;
  onRowClick?: (row: FileRow, event: MouseEvent) => void;
}) {
  const nested = (event: Event) => event.target instanceof Element && !!event.target.closest("button,a,input,label,[role=button]");

  const active = (row: FileRow) => !props.selecting && props.selection.selected().has(row.path);
  const icon = (row: FileRow) => {
    const busy = props.opening === row.path;
    if (busy) return <i class="ti ti-loader-2 animate-spin" aria-hidden="true" />;
    if (row.directory && active(row))
      return (
        <span class="filesv2-thumbnail" aria-hidden="true">
          <FileTypeIcon name={row.name} folder open />
        </span>
      );
    return <FileThumbnail baseId={props.baseId} entry={row} />;
  };
  const ariaSort = (key: "name" | "modified" | "size") =>
    props.sort?.key === key ? (props.sort.direction === "asc" ? "ascending" : "descending") : undefined;
  const header = (key: "name" | "modified" | "size", label: string) => (
    <span role="columnheader" aria-sort={ariaSort(key)} class={`filesv2-list__cell filesv2-list__cell--${key}`}>
      <Show when={props.onSort} fallback={label}>
        <button type="button" class="filesv2-list__sort" onClick={() => props.onSort?.(key)}>
          {label}
          <Show when={ariaSort(key)}>
            <i class={props.sort?.direction === "asc" ? "ti ti-chevron-up" : "ti ti-chevron-down"} aria-hidden="true" />
          </Show>
        </button>
      </Show>
    </span>
  );
  const virtual = (row: VirtualRow) => (
    <div
      role="row"
      class={`filesv2-list__row filesv2-list__row--virtual filesv2-list__row--${row.key}`}
      tabIndex={0}
      aria-label={row.label}
      onClick={row.onClick}
      onKeyDown={(event) => (event.key === "Enter" || event.key === " ") && (event.preventDefault(), row.onClick())}
    >
      <Show when={props.selecting}>
        <span role="gridcell" class="filesv2-list__cell filesv2-list__cell--check" />
      </Show>
      <span role="gridcell" class="filesv2-list__cell filesv2-list__cell--icon">
        {/* The entries' icon slot, so the icon column lines up and keeps its size. */}
        <span class="filesv2-thumbnail" aria-hidden="true">
          <i class={props.opening === row.key ? "ti ti-loader-2 animate-spin" : row.icon} />
        </span>
      </span>
      <span role="gridcell" class="filesv2-list__cell filesv2-list__cell--name">
        <span class="filesv2-list__name">{row.label}</span>
      </span>
      <span role="gridcell" class="filesv2-list__cell filesv2-list__cell--size" />
      <Show when={props.showModified}>
        <span role="gridcell" class="filesv2-list__cell filesv2-list__cell--modified" />
      </Show>
      <span role="gridcell" class="filesv2-list__cell filesv2-list__cell--info" />
    </div>
  );
  // Rows are keyed by path: a poll that brings new objects keeps the element of every row whose path stays, so the
  // list keeps its scroll position and the focus inside a row; the row's content follows the current object in place.
  const rowsByPath = createMemo(() => new Map(props.rows.map((row) => [row.path, row])));
  const paths = createMemo(() => props.rows.map((row) => row.path));
  return (
    <div
      class="filesv2-list"
      role="grid"
      aria-label={props.label}
      aria-multiselectable="true"
      data-selecting={props.selecting ? "true" : undefined}
      data-search={props.pathBase !== undefined && props.pathBase !== null ? "true" : undefined}
    >
      <div role="row" class="filesv2-list__head">
        <Show when={props.selecting}>
          <span role="columnheader" class="filesv2-list__cell filesv2-list__cell--check" />
        </Show>
        <span role="columnheader" class="filesv2-list__cell filesv2-list__cell--icon" />
        {header("name", props.messages.name)}
        {header("size", props.messages.size)}
        <Show when={props.showModified}>{header("modified", props.messages.modified)}</Show>
        <span role="columnheader" class="filesv2-list__cell filesv2-list__cell--info" />
      </div>
      <For each={paths()}>
        {(path) => {
          const row = createMemo<FileRow>((previous) => rowsByPath().get(path) ?? previous, rowsByPath().get(path)!);
          return (
            <Show
              when={!row().operation}
              fallback={
                <div role="row" class="filesv2-list__row filesv2-list__row--operation" data-state={row().operation!.state}>
                  <Show when={props.selecting}>
                    <span role="gridcell" class="filesv2-list__cell filesv2-list__cell--check" />
                  </Show>
                  <span role="gridcell" class="filesv2-list__cell filesv2-list__cell--icon">
                    <span class="filesv2-thumbnail" aria-hidden="true">
                      <i class={row().operation!.state === "failed" ? "ti ti-alert-triangle" : "ti ti-loader-2 animate-spin"} />
                    </span>
                  </span>
                  <span role="gridcell" class="filesv2-list__cell filesv2-list__cell--name">
                    <span class="filesv2-list__name" title={row().name}>
                      {row().name}
                    </span>
                    <span class="filesv2-list__operation-text" role={row().operation!.state === "failed" ? "alert" : "status"}>
                      {row().operation!.text}
                    </span>
                  </span>
                  <span role="gridcell" class="filesv2-list__cell filesv2-list__cell--operation">
                    <For each={row().operation!.actions}>
                      {(action) => (
                        <Button size="xs" variant="link" onClick={action.onClick}>
                          {action.label}
                        </Button>
                      )}
                    </For>
                  </span>
                </div>
              }
            >
              <div
                {...props.rowProps?.(row())}
                role="row"
                class="filesv2-list__row"
                classList={{ "filesv2-list__row--active": active(row()) }}
                aria-selected={props.selection.selected().has(path)}
                ref={(element) => props.selection.register(path, element)}
                tabIndex={props.selection.focused() === path ? 0 : -1}
                onFocus={() => props.selection.markFocused(path)}
                onClick={(event) => {
                  if (nested(event)) return;
                  props.onRowClick?.(row(), event);
                }}
                onDblClick={(event) => {
                  if (!nested(event)) props.onOpen(row());
                }}
                onContextMenu={() => props.onContextMenu?.(row())}
                onKeyDown={(event) => {
                  if (nested(event)) return;
                  if (props.selection.keyDown(event, path)) return;
                  if (event.key === "Enter") {
                    event.preventDefault();
                    props.onOpen(row());
                  }
                }}
              >
                <Show when={props.selecting}>
                  <span role="gridcell" class="filesv2-list__cell filesv2-list__cell--check">
                    <Checkbox
                      value={props.selection.selected().has(path)}
                      label={<span class="sr-only">{props.messages.select(row().name)}</span>}
                      onValueChange={() => props.selection.toggle(path)}
                    />
                  </span>
                </Show>
                <span role="gridcell" class="filesv2-list__cell filesv2-list__cell--icon">
                  {icon(row())}
                </span>
                <span role="gridcell" class="filesv2-list__cell filesv2-list__cell--name">
                  <Show
                    when={props.pathBase !== undefined && props.pathBase !== null && hitParts(path, props.pathBase, row().highlight)}
                    fallback={
                      <span class="filesv2-list__name" title={path}>
                        {row().name}
                      </span>
                    }
                  >
                    {(hit) => (
                      <>
                        <span class="filesv2-list__name" title={row().name}>
                          <MatchText text={hit().name} ranges={hit().nameRanges} />
                        </span>
                        <span class="filesv2-list__detail" title={hit().folder || props.hereLabel}>
                          <Show when={hit().folder} fallback={props.hereLabel}>
                            <MatchText text={hit().folder} ranges={hit().folderRanges} />
                          </Show>
                        </span>
                      </>
                    )}
                  </Show>
                </span>
                <span role="gridcell" class="filesv2-list__cell filesv2-list__cell--size">
                  <Show when={!row().directory}>
                    <Format.Bytes value={row().size} />
                  </Show>
                </span>
                <Show when={props.showModified}>
                  <span role="gridcell" class="filesv2-list__cell filesv2-list__cell--modified">
                    <Show when={row().fresh} fallback={<Format.DateTime value={row().modified} timeZone={props.timeZone} />}>
                      {(label) => (
                        <span class="filesv2-list__fresh">
                          <i class="ti ti-circle-check" aria-hidden="true" />
                          {label()}
                        </span>
                      )}
                    </Show>
                  </span>
                </Show>
                <span role="gridcell" class="filesv2-list__cell filesv2-list__cell--info">
                  {/* while choosing several, a tap anywhere on the row chooses it */}
                  <Show when={!props.selecting}>
                    <IconButton
                      size="xs"
                      variant="ghost"
                      class="filesv2-list__info"
                      label={props.messages.details(row().name)}
                      onClick={() => props.onDetails(row())}
                    >
                      <i class="ti ti-info-circle" aria-hidden="true" />
                    </IconButton>
                  </Show>
                </span>
              </div>
            </Show>
          );
        }}
      </For>
      <For each={props.after ?? []}>{virtual}</For>
    </div>
  );
}
