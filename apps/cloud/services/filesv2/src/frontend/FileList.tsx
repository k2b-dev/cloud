import { Button, Checkbox, type CollectionSelection, FileTypeIcon, formatFileViewSize, MatchText, useLocale } from "@k2b/ui";
import { createMemo, For, type JSX, Show } from "solid-js";

export type RowAttributes = JSX.HTMLAttributes<HTMLDivElement> & { [key: `data-${string}`]: string | undefined };

import type { FileEntry } from "../contracts";
import FileThumbnail from "./FileThumbnail";
import { rowDates } from "./row-dates";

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
  /** `danger: false` stands beside a "Discard" that loses nothing; no action of a file in the making is red. */
  actions: readonly { label: string; danger?: false; onClick: () => void }[];
};

/** Each poll brings new objects: a row that says the same is left alone. A file in the making carries functions and is always drawn. */
const sameRow = (before: FileRow, after: FileRow) =>
  before === after || (!before.operation && !after.operation && JSON.stringify(before) === JSON.stringify(after));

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
export default function FileList(props: {
  baseId: string;
  rows: readonly FileRow[];
  selection: CollectionSelection;
  label: string;
  /** Search hits show their matches and their folder below this searched folder. */
  pathBase?: string | null;
  /** The quiet text beside a hit directly in the searched folder, such as that folder's name. */
  hereLabel?: string;
  /** The request's time and zone, shared with the details and the history; without them a date is written in full. */
  dates?: { now: string; timeZone: string };
  /** Folder currently being opened; its icon becomes a spinner instead of a separate loader. */
  opening?: string | null;
  /** Checkboxes are shown only while the user is selecting. */
  selecting?: boolean;
  /** Host attributes per row, for example drag-and-drop handlers and the attributes their styling reads. */
  rowProps?: (row: FileRow) => RowAttributes;
  messages: {
    name: string;
    size: string;
    modified: string;
    modifiedBy: string;
    shared: string;
    today: (time: string) => string;
    yesterday: (time: string) => string;
    actions: (name: string) => string;
    select: (name: string) => string;
    /** The button at the end of the column heads: starts or ends choosing several. */
    selectSeveral: string;
  };
  /** Current order; clicking a column header asks the host to sort by it. */
  sort?: { key: "name" | "modified" | "size" | "type"; direction: "asc" | "desc" };
  onSort?: (key: "name" | "modified" | "size") => void;
  onOpen: (row: FileRow) => void;
  /** The "…" at the end of a row: opens the menu of its commands at that button. */
  onMenu: (row: FileRow, button: HTMLElement) => void;
  /** With a pointer, pressing a row's icon chooses the row and starts choosing several. */
  onPick: (row: FileRow) => void;
  /** Starts or ends choosing several; absent while there is nothing to choose. */
  onSelecting?: () => void;
  onContextMenu?: (row: FileRow) => void;
  onRowClick?: (row: FileRow, event: MouseEvent) => void;
}) {
  const nested = (event: Event) => event.target instanceof Element && !!event.target.closest("button,a,input,label,[role=button]");

  const locale = useLocale();
  const written = createMemo(() => rowDates(locale(), props.dates, { today: props.messages.today, yesterday: props.messages.yesterday }));
  const when = (row: FileRow) => (
    <time datetime={row.modified} title={written()(row.modified).exact}>
      {written()(row.modified).text}
    </time>
  );
  const size = (row: FileRow) => formatFileViewSize(row.size, locale());
  const active = (row: FileRow) => !props.selecting && props.selection.selected().has(row.path);
  // The conditions stand in `Show`, so opening a file or a fresh listing leaves every other row's preview as it is.
  const icon = (row: () => FileRow) => (
    <Show when={props.opening !== row().path} fallback={<i class="ti ti-loader-2 animate-spin" aria-hidden="true" />}>
      <Show when={row().directory && active(row())} fallback={<FileThumbnail baseId={props.baseId} entry={row()} />}>
        <span class="filesv2-thumbnail" aria-hidden="true">
          <FileTypeIcon name={row().name} folder open />
        </span>
      </Show>
    </Show>
  );
  const ariaSort = (key: "name" | "modified" | "size") =>
    props.sort?.key === key ? (props.sort.direction === "asc" ? "ascending" : "descending") : undefined;
  const header = (key: "name" | "modified" | "size", label: string, columns?: number) => (
    <span role="columnheader" aria-colspan={columns} aria-sort={ariaSort(key)} class={`filesv2-list__cell filesv2-list__cell--${key}`}>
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
  const shared = (row: FileRow) => (
    <Show when={row.facts?.links}>
      <i class="ti ti-link filesv2-list__shared" role="img" aria-label={props.messages.shared} title={props.messages.shared} />
    </Show>
  );
  const fresh = (label: () => string) => (
    <span class="filesv2-list__fresh">
      <i class="ti ti-circle-check" aria-hidden="true" />
      {label()}
    </span>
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
        {header("name", props.messages.name, 2)}
        <span role="columnheader" class="filesv2-list__cell filesv2-list__cell--author">
          {props.messages.modifiedBy}
        </span>
        {header("modified", props.messages.modified)}
        {header("size", props.messages.size)}
        <span role="columnheader" class="filesv2-list__cell filesv2-list__cell--menu">
          <Show when={props.onSelecting}>
            {(toggle) => (
              <button
                type="button"
                class="filesv2-row-menu"
                aria-label={props.messages.selectSeveral}
                title={props.messages.selectSeveral}
                aria-pressed={!!props.selecting}
                onClick={() => toggle()()}
              >
                <i class="ti ti-square-check" aria-hidden="true" />
              </button>
            )}
          </Show>
        </span>
      </div>
      <For each={paths()}>
        {(path) => {
          const row = createMemo<FileRow>((previous) => rowsByPath().get(path) ?? previous, rowsByPath().get(path)!, { equals: sameRow });
          return (
            <Show
              when={!row().operation}
              fallback={
                <div role="row" class="filesv2-list__row filesv2-list__row--operation" data-state={row().operation!.state}>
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
                <span role="gridcell" class="filesv2-list__cell filesv2-list__cell--icon" data-pick={props.selecting ? "box" : "sign"}>
                  <Show
                    when={props.selecting}
                    fallback={
                      <>
                        {icon(row)}
                        {/* for the pointer alone: the keyboard chooses with the row's own keys, a finger with "Select" */}
                        <button
                          type="button"
                          class="filesv2-list__pick"
                          tabIndex={-1}
                          aria-label={props.messages.select(row().name)}
                          onClick={() => props.onPick(row())}
                        />
                      </>
                    }
                  >
                    <Checkbox
                      value={props.selection.selected().has(path)}
                      label={<span class="sr-only">{props.messages.select(row().name)}</span>}
                      onValueChange={() => props.selection.toggle(path)}
                    />
                  </Show>
                </span>
                <span role="gridcell" class="filesv2-list__cell filesv2-list__cell--name">
                  <Show
                    when={props.pathBase !== undefined && props.pathBase !== null && hitParts(path, props.pathBase, row().highlight)}
                    fallback={
                      <span class="filesv2-list__title">
                        <span class="filesv2-list__name" title={path}>
                          {row().name}
                        </span>
                        {shared(row())}
                      </span>
                    }
                  >
                    {(hit) => (
                      <>
                        <span class="filesv2-list__title">
                          <span class="filesv2-list__name" title={row().name}>
                            <MatchText text={hit().name} ranges={hit().nameRanges} />
                          </span>
                          {shared(row())}
                        </span>
                        <span class="filesv2-list__detail" title={hit().folder || props.hereLabel}>
                          <Show when={hit().folder} fallback={props.hereLabel}>
                            <MatchText text={hit().folder} ranges={hit().folderRanges} />
                          </Show>
                        </span>
                      </>
                    )}
                  </Show>
                  {/* the phone has no columns: what they say stands under the name */}
                  <span class="filesv2-list__sub">
                    <Show when={row().fresh} fallback={when(row())}>
                      {fresh}
                    </Show>
                    <Show when={!row().directory}>{` · ${size(row())}`}</Show>
                  </span>
                </span>
                <span role="gridcell" class="filesv2-list__cell filesv2-list__cell--author" title={row().facts?.author?.name}>
                  {row().facts?.author?.name}
                </span>
                <span role="gridcell" class="filesv2-list__cell filesv2-list__cell--modified">
                  <Show when={row().fresh} fallback={when(row())}>
                    {fresh}
                  </Show>
                </span>
                <span role="gridcell" class="filesv2-list__cell filesv2-list__cell--size">
                  <Show when={!row().directory}>{size(row())}</Show>
                </span>
                <span role="gridcell" class="filesv2-list__cell filesv2-list__cell--menu">
                  {/* while choosing several, a tap anywhere on the row chooses it */}
                  <Show when={!props.selecting}>
                    <button
                      type="button"
                      class="filesv2-row-menu"
                      aria-label={props.messages.actions(row().name)}
                      aria-haspopup="menu"
                      onClick={(event) => props.onMenu(row(), event.currentTarget)}
                    >
                      <i class="ti ti-dots" aria-hidden="true" />
                    </button>
                  </Show>
                </span>
              </div>
            </Show>
          );
        }}
      </For>
    </div>
  );
}
