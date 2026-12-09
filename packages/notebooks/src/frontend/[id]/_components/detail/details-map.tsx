import { VirtualList, type VirtualPaging } from "@k2b/ui/v2";
import { createMemo, createSignal, For, Index, type JSX, onCleanup, onMount, Show } from "solid-js";

/*
 * The drawn parts of a note's details, ported from cloud-dev/notebooks-details-v2 v1, direction B "Gliederung als
 * Rückgrat" (note-details.port.css). Plain markup without v2 controls: `NoteDetails` places each part inside a v2
 * `Canvas` and hands in the v2 controls (fields, buttons) where a part needs one; a list of links keeps its rows in a
 * `VirtualList`, which draws the port's markup.
 */

/** A person shown as a face: a picture over the initials on their colour. */
export type Face = { id: string; name: string; color?: string; src?: string };

const initials = (name: string) =>
  name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");

/** One face, 16 or 22 px; `live` adds the green dot of someone here now. */
export const FaceMark = (props: { face: Face; size: 16 | 22; live?: boolean }) => (
  <span
    class="nb-av"
    classList={{ "nb-s16": props.size === 16, "nb-s22": props.size === 22, "nb-live": props.live === true }}
    style={{ "--nb-h": props.face.color }}
    // the initials are drawn, not written: the face is a picture of a name the row says in words
    data-initials={initials(props.face.name)}
    aria-hidden="true"
  >
    <Show when={props.face.src}>
      {(src) => <img src={src()} alt="" loading="lazy" onError={(event) => event.currentTarget.remove()} />}
    </Show>
  </span>
);

/** The done share of tasks as a 14 px ring: the app's colour, green once all are done. */
export const TaskRing = (props: { done: number; total: number }) => (
  <span
    class="nb-ring"
    classList={{ "nb-full": props.total > 0 && props.done >= props.total }}
    style={{ "--nb-p": String(props.total > 0 ? Math.round((props.done / props.total) * 100) : 0) }}
    aria-hidden="true"
  />
);

/** A heading of the outline as the map draws it, with its sub-headings. */
export type MapRow = {
  id: string;
  text: string;
  tasks?: { done: number; total: number };
  /** Its text differs from the version of a day ago. */
  changed: boolean;
  /** Who writes under it now. */
  writers: Face[];
  children: MapRow[];
};

export type OutlineWords = {
  tasks: (done: number, total: number) => string;
  changed: string;
  writes: (names: string) => string;
};

type BranchProps = {
  rows: MapRow[];
  current: string | null;
  words: OutlineWords;
  onOpen: (id: string) => void;
};

/**
 * The outline as a tree with lines: per heading its text, then a slot on the right that holds, from the end, the task
 * ring with "done/total", up to two faces of who writes there with "+n", and the dot of a change since yesterday. The
 * row of the current section is tinted. Rows keep their elements when a new outline arrives (`Index`).
 */
const Branch = (props: BranchProps) => (
  <Index each={props.rows}>
    {(row) => (
      <li>
        <button
          type="button"
          class="nb-tn"
          classList={{ "nb-cur": props.current === row().id }}
          aria-current={props.current === row().id ? "location" : undefined}
          data-heading={row().id}
          onClick={() => props.onOpen(row().id)}
        >
          <span class="nb-nm">{row().text}</span>
          <Show when={row().changed || row().writers.length > 0 || (row().tasks?.total ?? 0) > 0}>
            <span class="nb-slot">
              <Show when={row().changed}>
                <span class="nb-chg" title={props.words.changed} />
                <span class="nb-sr">{` · ${props.words.changed}`}</span>
              </Show>
              <Show when={row().writers.length > 0}>
                <span class="nb-faces">
                  <For each={row().writers.slice(0, 2)}>{(face) => <FaceMark face={face} size={16} />}</For>
                </span>
                <Show when={row().writers.length > 2}>
                  <span class="nb-tk" aria-hidden="true">{`+${row().writers.length - 2}`}</span>
                </Show>
                <span class="nb-sr">{` · ${props.words.writes(
                  row()
                    .writers.map((face) => face.name)
                    .join(", "),
                )}`}</span>
              </Show>
              <Show when={row().tasks && row().tasks!.total > 0 ? row().tasks : undefined}>
                {(tasks) => (
                  <>
                    <span class="nb-tk" aria-hidden="true">
                      <TaskRing done={tasks().done} total={tasks().total} />
                      {`${tasks().done}/${tasks().total}`}
                    </span>
                    <span class="nb-sr">{` · ${props.words.tasks(tasks().done, tasks().total)}`}</span>
                  </>
                )}
              </Show>
            </span>
          </Show>
        </button>
        <Show when={row().children.length > 0}>
          <ul>
            <Branch rows={row().children} current={props.current} words={props.words} onOpen={props.onOpen} />
          </ul>
        </Show>
      </li>
    )}
  </Index>
);

/** The outline section: its head with the note's tasks, the tree, "n more headings" and the legend of the dot. */
export const OutlineMap = (props: {
  title: string;
  count: number;
  /** All tasks of the note, for the head's ring. */
  tasks: { done: number; total: number };
  tasksLabel: string;
  rows: MapRow[];
  current: string | null;
  words: OutlineWords;
  onOpen: (id: string) => void;
  /** "n more headings" or "show fewer", when the outline is longer than its open part. */
  more?: { label: string; expanded: boolean; onToggle: () => void };
  /** Whether a dot stands anywhere: the legend's dot and words show only then, its line always. */
  anyChanged: boolean;
  /** The comparison with yesterday failed: said in the legend's place, with its retry where the changes are linked. */
  failed?: { label: string; retry: string; onRetry: () => void };
  changes: { label: string; href: string };
}) => (
  <section class="nb-dsec" aria-labelledby="nb-details-contents">
    <h3 id="nb-details-contents">
      {props.title} <em>{props.count}</em>
      <Show when={props.tasks.total > 0}>
        <span class="nb-end">
          <TaskRing done={props.tasks.done} total={props.tasks.total} />
          {props.tasksLabel}
        </span>
      </Show>
    </h3>
    <ul class="nb-tree" aria-label={props.title}>
      <Branch rows={props.rows} current={props.current} words={props.words} onOpen={props.onOpen} />
    </ul>
    <Show when={props.more}>
      {(more) => (
        <button type="button" class="nb-more" aria-expanded={more().expanded} onClick={() => more().onToggle()}>
          <i class={`ti ${more().expanded ? "ti-chevron-up" : "ti-chevron-down"}`} aria-hidden="true" />
          {more().label}
        </button>
      )}
    </Show>
    {/* The legend's line stands from the first picture on, so the dots arriving after the panel opened move nothing. */}
    <div class="nb-tleg">
      <Show
        when={props.failed}
        fallback={
          <>
            <span class="nb-tleg-key" data-shown={props.anyChanged ? "" : undefined} aria-hidden={props.anyChanged ? undefined : "true"}>
              <span class="nb-chg" />
              {props.words.changed}
            </span>
            <a class="nb-lnk" href={props.changes.href}>
              {props.changes.label}
            </a>
          </>
        }
      >
        {(failed) => (
          <>
            <span class="nb-tleg-failed" role="alert">
              {failed().label}
            </span>
            <button type="button" class="nb-lnk" onClick={failed().onRetry}>
              {failed().retry}
            </button>
          </>
        )}
      </Show>
    </div>
  </section>
);

/** A note's tasks in a section of their own, for a note without an outline. */
export const TasksOnly = (props: { title: string; tasks: { done: number; total: number }; tasksLabel: string }) => (
  <section class="nb-dsec" aria-labelledby="nb-details-tasks">
    <h3 id="nb-details-tasks">
      {props.title}
      <span class="nb-end">
        <TaskRing done={props.tasks.done} total={props.tasks.total} />
        {props.tasksLabel}
      </span>
    </h3>
  </section>
);

/** A comment as the short list draws it: the face on the title edge, name and time, at most two lines of text. */
export type PreviewComment = { id: string; author: Face; name: string; time: string; text: string };

/** The newest comments, the way to all of them, and the field to add one (`field`, a v2 input). */
export const CommentsPreview = (props: {
  title: string;
  total: number;
  all?: { label: string; onOpen: () => void };
  comments: PreviewComment[];
  /** What stands instead of the comments while they load or failed, or "none yet". */
  state?: JSX.Element;
  field?: JSX.Element;
}) => (
  <section class="nb-dsec nb-cmts" aria-labelledby="nb-details-comments">
    <h3 id="nb-details-comments">
      {props.title}
      <Show when={props.total > 0}>
        {" "}
        <em>{props.total}</em>
      </Show>
      <Show when={props.all}>
        {(all) => (
          <span class="nb-end">
            <button type="button" class="nb-lnk" data-view="comments" onClick={() => all().onOpen()}>
              {all().label}
            </button>
          </span>
        )}
      </Show>
    </h3>
    {props.state}
    <For each={props.comments}>
      {(comment) => (
        <div class="nb-cm">
          <FaceMark face={comment.author} size={22} />
          <div class="nb-txt">
            <div class="nb-l1">
              <b>{comment.name}</b>
              {comment.time}
            </div>
            <p>{comment.text}</p>
          </div>
        </div>
      )}
    </For>
    <Show when={props.field}>
      <div class="nb-cfield">{props.field}</div>
    </Show>
  </section>
);

/** A row of the index: a symbol, a name and a count, opening its list in the panel; without anything, no arrow. */
export type IndexRow = {
  key: string;
  icon: string;
  label: string;
  count?: string;
  /** Opens the list in the panel; a row without it only says what there is. */
  onOpen?: () => void;
  /** Only on the phone, where it stands in place of its section (the comments). */
  phone?: boolean;
};

const IndexLine = (props: { row: IndexRow }) => (
  <>
    <i class={`ti ti-${props.row.icon}`} aria-hidden="true" />
    <span class="nb-nm">{props.row.label}</span>
    <Show when={props.row.count !== undefined}>
      <span class="nb-ct">{props.row.count}</span>
    </Show>
    <i class="ti ti-chevron-right nb-chev" style={{ visibility: props.row.onOpen ? undefined : "hidden" }} aria-hidden="true" />
  </>
);

/** The connections and the rest as a short index under the comments; tags stand as chips in their own row. */
export const IndexSection = (props: {
  label: string;
  rows: IndexRow[];
  /** The row of tags: chips, or a hint when there are none. */
  tags: JSX.Element;
  tagsLabel: string;
  more: IndexRow;
}) => (
  <section class="nb-dsec nb-ix" aria-label={props.label}>
    <Index each={props.rows}>
      {(row) => (
        <Show
          when={row().onOpen}
          fallback={
            <div class="nb-rw" classList={{ "nb-phone": row().phone === true }}>
              <IndexLine row={row()} />
            </div>
          }
        >
          {(open) => (
            <button
              type="button"
              class="nb-rw"
              classList={{ "nb-phone": row().phone === true }}
              data-view={row().key}
              onClick={() => open()()}
            >
              <IndexLine row={row()} />
            </button>
          )}
        </Show>
      )}
    </Index>
    <div class="nb-rw nb-tags" role="group" aria-label={props.tagsLabel}>
      <i class="ti ti-tag" aria-hidden="true" />
      {props.tags}
    </div>
    <button type="button" class="nb-rw" data-view={props.more.key} onClick={() => props.more.onOpen?.()}>
      <IndexLine row={props.more} />
    </button>
  </section>
);

/** A note in a list of links: its notebook for the group header, and what the row shows. */
export type LinkRow = {
  key: string;
  title: string;
  href: string;
  meta: string;
  group: string;
  groupId: string;
  groupCount?: string;
  color?: string;
};

/** A row of a list of links, or the head of a notebook's group of them. */
type LinkEntry = { key: string; row: LinkRow; head: boolean };

/** Where the details' rows grow for touch (note-details.port.css: 32 px, 40 px on the phone). */
const PHONE_ROWS = "not all and (min-width: 768px)";

/**
 * An opened list of links in the panel: the search field (`search`), the notes grouped by notebook with each group's
 * count, and at its end what loads more (`end`). A group header stands where the notebook changes. The list draws only
 * the rows in view and, with `paging`, loads the next page before its end (#5064); a group header is a row of its own
 * in the port's look.
 */
export const LinkList = (props: {
  label: string;
  search?: JSX.Element;
  rows: LinkRow[];
  grouped: boolean;
  end?: JSX.Element;
  paging?: VirtualPaging;
  restoreKey?: string;
}) => {
  /** A group's header and its rows, in the list's order; a header's key names the first row after it. */
  const entries = createMemo(() => {
    const out: LinkEntry[] = [];
    props.rows.forEach((row, index) => {
      if (props.grouped && (index === 0 || props.rows[index - 1]?.groupId !== row.groupId))
        out.push({ key: `group:${row.groupId}:${row.key}`, row, head: true });
      out.push({ key: row.key, row, head: false });
    });
    return out;
  });
  /** A row's time is told again when the list grows, as it is when the list opens. */
  const meta = (row: LinkRow) => {
    entries();
    return row.meta;
  };
  const [phone, setPhone] = createSignal(false);
  onMount(() => {
    const media = window.matchMedia(PHONE_ROWS);
    const follow = () => setPhone(media.matches);
    follow();
    media.addEventListener("change", follow);
    onCleanup(() => media.removeEventListener("change", follow));
  });
  return (
    <section class="nb-dsec nb-links" aria-label={props.label}>
      <Show when={props.search}>
        <div class="nb-search">{props.search}</div>
      </Show>
      <VirtualList
        items={entries()}
        rowKey={(entry) => entry.key}
        label={props.label}
        restoreKey={props.restoreKey}
        rowHeight={phone() ? 40 : 32}
        paging={props.paging}
        loadingRow={() => <LinkRowLoading />}
        row={(entry) => (
          <Show
            when={!entry().head}
            fallback={
              <div class="nb-grp">
                {entry().row.group}
                <Show when={entry().row.groupCount}>
                  <em>{entry().row.groupCount}</em>
                </Show>
              </div>
            }
          >
            <a class="nb-rw" href={entry().row.href}>
              <span class="nb-mark" style={{ "--nb-c": entry().row.color }} aria-hidden="true">
                <i class="ti ti-file-text" />
              </span>
              <span class="nb-nm">{entry().row.title}</span>
              <span class="nb-mt">{meta(entry().row)}</span>
            </a>
          </Show>
        )}
      />
      {props.end}
    </section>
  );
};

/** One row of a list of links that is still loading: blank, in the row's own box, so nothing moves when it comes. */
const LinkRowLoading = () => (
  <div class="nb-rw nb-rw-loading">
    <span class="nb-mark" />
    <span class="nb-nm">
      <span class="nb-link-bar" />
    </span>
    <span class="nb-mt">
      <span class="nb-link-bar" />
    </span>
  </div>
);

/** Rows of a list of links that are still loading: blank, in the rows' own boxes, so nothing moves when they come. */
export const LinkRowsLoading = (props: { rows: number; label: string }) => (
  <div class="nb-backlinks-loading">
    <span class="sr-only" role="status" aria-live="polite">
      {props.label}
    </span>
    <div aria-hidden="true">
      <For each={Array.from({ length: props.rows })}>{() => <LinkRowLoading />}</For>
    </div>
  </div>
);
