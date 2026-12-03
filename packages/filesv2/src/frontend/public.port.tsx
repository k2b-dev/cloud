import { children, createMemo, For, type JSX, Show } from "solid-js";

/**
 * PORT of the approved mockup cloud-dev/core-besucherseiten-v2, Empfang direction A, motifs 20 (datei), 21 (ordner), 22
 * (freigabe-passwort) and 23 (freigabe-abgelaufen) (MOCKUP-PORT STANDARD): the task of a share's visitor page as the
 * mockup's own markup, styled by `styles/public.port.css` under `.fp-task`. The page places it in the visitor frame;
 * the islands hand in the @k2b/ui parts it lays out (buttons, the field, notices), so this file holds only layout.
 */

/** The sign of a thing: its symbol in the colour of its kind (a folder amber, a PDF red, a picture green, …). */
export type PublicSign = { icon: string; color: string };

/** The task of the page: one section, named by its heading. */
export function PublicTask(props: { children: JSX.Element }) {
  return (
    <section class="fp-task" aria-labelledby="fp-task-title">
      {props.children}
    </section>
  );
}

/** The head of a share: its sign, its title and one quiet line, and the page's one action at its end. */
export function PublicHead(props: { sign: PublicSign; title: string; meta: string; action?: JSX.Element }) {
  // resolved once, so the action is made once however often the head reads it
  const action = children(() => props.action);
  return (
    <div class="fp-head">
      <span class="fp-mark" data-size="l" style={{ "--fp-c": props.sign.color }} aria-hidden="true">
        <i class={`ti ti-${props.sign.icon}`} />
      </span>
      <div class="fp-grow">
        <h1 id="fp-task-title">{props.title}</h1>
        <Show when={props.meta}>
          <p class="fp-meta">{props.meta}</p>
        </Show>
      </div>
      <Show when={action()}>
        <div class="fp-end">{action()}</div>
      </Show>
    </div>
  );
}

/** The note of the person who shared the link, with who wrote it above it (or the page's own sentence, without). */
export function PublicNote(props: { who: string; text: string }) {
  return (
    <p class="fp-note">
      <Show when={props.who}>
        <span>{props.who}</span>
      </Show>
      {props.text}
    </p>
  );
}

/** The picture of a single file (its first page, or the image itself) directly on the visitor frame’s wash. */
export function PublicPreview(props: { label: string; picture: JSX.Element }) {
  return (
    <div class="fp-preview" role="img" aria-label={props.label}>
      {props.picture}
    </div>
  );
}

/** One entry of a list: its picture or sign, its name and one quiet line, and its deed at the end. */
export function PublicRow(props: {
  sign: PublicSign;
  picture?: string;
  name: string;
  meta: string;
  end: JSX.Element;
  onOpen?: () => void;
  loading?: boolean;
}) {
  let loadedRow: HTMLLIElement | undefined;
  const endWidth = createMemo<number>(
    (previous) => {
      props.loading;
      return loadedRow?.isConnected ? (loadedRow.lastElementChild?.getBoundingClientRect().width ?? previous) : previous;
    },
    props.onOpen ? 16 : 32,
  );
  const body = (
    <>
      <span class="fp-mark" style={{ "--fp-c": props.sign.color }} aria-hidden="true">
        <i class={`ti ti-${props.sign.icon}`} />
        <Show when={props.picture}>{(src) => <img src={src()} alt="" loading="lazy" decoding="async" />}</Show>
      </span>
      <span class="fp-row-text">
        <span class="fp-row-name">{props.name}</span>
        <span class="fp-row-meta">{props.meta}</span>
      </span>
    </>
  );
  return (
    <Show
      when={!props.loading}
      fallback={
        <li class="fp-row" data-loading="" aria-hidden="true">
          <div class="fp-row-face">
            <span class="fp-mark" />
            <span class="fp-row-text">
              <span class="fp-row-name">&nbsp;</span>
              <span class="fp-row-meta">&nbsp;</span>
            </span>
          </div>
          <span class="fp-loading-end" style={{ width: `${endWidth()}px` }} />
        </li>
      }
    >
      <li ref={loadedRow} class="fp-row">
        <Show when={props.onOpen} fallback={<div class="fp-row-face">{body}</div>}>
          {(open) => (
            <button type="button" class="fp-row-face" onClick={() => open()()}>
              {body}
            </button>
          )}
        </Show>
        {props.end}
      </li>
    </Show>
  );
}

/**
 * The entries of a download link: the way back while a folder is open, its notices, the rows under a line (or one
 * quiet line when the folder is empty), and "load more".
 */
export function PublicEntries(props: {
  label: string;
  loading: boolean;
  open: boolean;
  back: JSX.Element;
  path: string;
  notices: JSX.Element;
  failure?: JSX.Element;
  filled: boolean;
  rows: JSX.Element;
  empty: string;
  hasMore: boolean;
  more: JSX.Element;
  status?: string;
}) {
  return (
    <div class="fp-entries" aria-busy={props.loading ? "true" : undefined}>
      <Show when={props.open}>
        <div
          class="fp-path"
          data-loading={props.loading ? "" : undefined}
          aria-hidden={props.loading ? "true" : undefined}
          inert={props.loading}
        >
          <Show when={!props.loading}>
            {props.back}
            <span>{props.path}</span>
          </Show>
        </div>
      </Show>
      {props.notices}
      <Show
        when={props.failure}
        fallback={
          <>
            <Show when={props.status}>
              {(label) => (
                <span class="fp-loading-status" role="status">
                  {label()}
                </span>
              )}
            </Show>
            <Show when={props.filled || props.loading} fallback={<p class="fp-empty">{props.empty}</p>}>
              <ul class="fp-rows" aria-label={props.loading ? undefined : props.label}>
                {props.rows}
              </ul>
            </Show>
            <Show when={props.hasMore}>
              <div
                class="fp-more"
                data-loading={props.loading ? "" : undefined}
                aria-hidden={props.loading ? "true" : undefined}
                inert={props.loading}
              >
                <Show when={!props.loading}>{props.more}</Show>
              </div>
            </Show>
          </>
        }
      >
        {(failure) => failure()}
      </Show>
    </div>
  );
}

/** The password of a protected share: its heading and sentence, the field, then the one action across the column. */
export function PublicPasswordForm(props: {
  title: string;
  lede: string;
  onSubmit: (event: SubmitEvent) => void;
  field: JSX.Element;
  submit: JSX.Element;
}) {
  return (
    <>
      <h1 id="fp-task-title">{props.title}</h1>
      <p class="fp-lede">{props.lede}</p>
      <form class="fp-form" onSubmit={(event) => props.onSubmit(event)}>
        {props.field}
        <div class="fp-wide">{props.submit}</div>
      </form>
    </>
  );
}

/** A link that no longer opens its share: what happened and what the visitor can do, without a button into nothing. */
export function PublicGone(props: { title: string; text: string }) {
  return (
    <PublicTask>
      <span class="fp-mark" data-size="l" data-tone="quiet" aria-hidden="true">
        <i class="ti ti-link-off" />
      </span>
      <h1 id="fp-task-title" class="fp-stop-title">
        {props.title}
      </h1>
      <p class="fp-lede">{props.text}</p>
    </PublicTask>
  );
}

/** The one place of an inbox to choose files, which also shows when files are dragged over the page. */
export function PublicDrop(props: { dropping: boolean; choose: JSX.Element; text: string; input: JSX.Element }) {
  return (
    <div class="fp-drop" data-dropping={props.dropping ? "" : undefined}>
      <i class="ti ti-cloud-upload" aria-hidden="true" />
      {props.choose}
      <span>{props.text}</span>
      {props.input}
    </div>
  );
}

/** A quiet line of the page, such as who sees the uploads of an inbox. */
export function PublicHint(props: { text: string }) {
  return <p class="fp-hint">{props.text}</p>;
}

/** Pending entries retain the current row count and reserve the same file mark. */
export function PublicRowsLoading(props: { rows: number; meta?: boolean; end?: boolean }) {
  return (
    <>
      <For each={Array.from({ length: props.rows }, (_, index) => index)}>
        {() => (
          <li class="fp-row" data-loading="" aria-hidden="true">
            <div class="fp-row-face">
              <span class="fp-mark" />
              <span class="fp-row-text">
                <span class="fp-row-name">&nbsp;</span>
                <Show when={props.meta}>
                  <span class="fp-row-meta">&nbsp;</span>
                </Show>
              </span>
            </div>
            <Show when={props.end}>
              <span class="fp-loading-end" />
            </Show>
          </li>
        )}
      </For>
    </>
  );
}

/** A titled list of names under a line, with "load more" under it while there is more. */
export function PublicNames(props: {
  title: string;
  names: readonly string[];
  icon: string;
  hasMore?: boolean;
  more?: JSX.Element;
  loadingMore?: JSX.Element;
  status?: string;
}) {
  return (
    <section class="fp-names" aria-label={props.title}>
      <h2>{props.title}</h2>
      <Show when={props.status}>
        {(label) => (
          <span class="fp-loading-status" role="status">
            {label()}
          </span>
        )}
      </Show>
      <ul class="fp-rows">
        <For each={props.names}>
          {(name) => (
            <li class="fp-row">
              <div class="fp-row-face">
                <span class="fp-mark" aria-hidden="true">
                  <i class={`ti ti-${props.icon}`} />
                </span>
                <span class="fp-row-text">
                  <span class="fp-row-name">{name}</span>
                </span>
              </div>
            </li>
          )}
        </For>
        <Show when={props.loadingMore}>{props.loadingMore}</Show>
      </ul>
      <Show when={props.hasMore}>
        <div class="fp-more">{props.more}</div>
      </Show>
    </section>
  );
}
