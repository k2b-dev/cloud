import { Index, type JSX, Show } from "solid-js";

/*
 * The drawn parts of a note's details, ported from cloud-dev/notebooks-details-v2 v1, direction B "Gliederung als
 * Rückgrat" (note-details.port.css). Plain markup without v2 controls: `NoteDetails` places each part inside a v2
 * `Canvas` and hands in the v2 controls (fields, buttons) where a part needs one, also the `VirtualList` that draws a
 * list of links as `LinkEntryView`s.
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

/** One face, 22 px, in the head of the details; `live` adds the green dot of someone here now. */
export const FaceMark = (props: { face: Face; live?: boolean }) => (
  <span
    class="nb-av nb-s22"
    classList={{ "nb-live": props.live === true }}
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

/** The tasks of the whole note, in a section of their own. */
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

/** A row of the index: a symbol, a name and a count, opening its list in the panel; without anything, no arrow. */
export type IndexRow = {
  key: string;
  icon: string;
  label: string;
  count?: string;
  /** Opens the list in the panel; a row without it only says what there is. */
  onOpen?: () => void;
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

/** Each connection opens directly after its row. Tags stay in the same pane. */
export const IndexSection = (props: {
  label: string;
  rows: IndexRow[];
  /** The row of tags: chips, or a hint when there are none. */
  tags: JSX.Element;
  tagsLabel: string;
  expanded: string;
  children: JSX.Element;
}) => (
  <section class="nb-dsec nb-ix" aria-label={props.label}>
    <Index each={props.rows}>
      {(row) => (
        <>
          <Show
            when={row().onOpen}
            fallback={
              <div class="nb-rw">
                <IndexLine row={row()} />
              </div>
            }
          >
            {(open) => (
              <button
                type="button"
                class="nb-rw"
                aria-expanded={props.expanded === row().key}
                data-view={row().key}
                onClick={() => open()()}
              >
                <IndexLine row={row()} />
              </button>
            )}
          </Show>
          <Show when={props.expanded === row().key}>{props.children}</Show>
        </>
      )}
    </Index>
    <div class="nb-rw nb-tags" role="group" aria-label={props.tagsLabel}>
      <i class="ti ti-tag" aria-hidden="true" />
      {props.tags}
    </div>
  </section>
);

export type LinkRow = {
  key: string;
  title: string;
  href: string;
  meta: string;
};

export const LinkEntryView = (props: { row: LinkRow }) => (
  <a class="nb-rw" href={props.row.href}>
    <span class="nb-mark" aria-hidden="true">
      <i class="ti ti-file-text" />
    </span>
    <span class="nb-nm">{props.row.title}</span>
    <span class="nb-mt">{props.row.meta}</span>
  </a>
);

/** One row of a list of links that is still loading: blank, in the row's own box, so nothing moves when it comes. */
export const LinkRowLoading = () => (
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
