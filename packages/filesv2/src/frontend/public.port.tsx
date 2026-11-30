import { children, For, type JSX, Show } from "solid-js";
import type { PublicFact } from "./public-facts";

/**
 * PORT of the approved mockup cloud-dev/w4-grids-home v3, sections p-pubdoc and p-pubform (MOCKUP-PORT STANDARD,
 * 29.11.): the content of a share's visitor page as the mockup's own markup, styled by `styles/public.port.css` under
 * `.fp-pub`. `PublicShareView` places it in a `Canvas`; the islands hand in the @k2b/ui parts it lays out (buttons, the
 * field, lists, notices), so behaviour stays @k2b/ui and this file holds only layout.
 */

/** The page's reading column, the one child of its Canvas: the mockup's 680 px, the full width on the phone. */
export function PublicColumn(props: { children: JSX.Element }) {
  return (
    <div class="fp-pub">
      <div class="fp-pub-col">{props.children}</div>
    </div>
  );
}

/** The head of a share: its sign in the app's colour, its title and one sentence, and the page's one action. */
export function PublicHead(props: { icon: string; title: string; sentence: string; action?: JSX.Element }) {
  // resolved once, so the action is made once however often the head reads it
  const action = children(() => props.action);
  return (
    <header class="fp-pub-head">
      <span class="fp-pub-mark" aria-hidden="true">
        <i class={`ti ti-${props.icon}`} />
      </span>
      <div>
        <h1>{props.title}</h1>
        <p>{props.sentence}</p>
      </div>
      <Show when={action()}>
        <div class="fp-pub-acts">{action()}</div>
      </Show>
    </header>
  );
}

/** The facts of a share under its head, label above value; a link on its last day shows its time left in amber. */
export function PublicFacts(props: { facts: readonly PublicFact[] }) {
  return (
    <dl class="fp-pub-facts">
      <For each={props.facts}>
        {(fact) => (
          <div data-wide-only={fact.wideOnly ? "" : undefined}>
            <dt>{fact.label}</dt>
            <dd>
              {fact.value}
              <Show when={fact.left}>{(left) => <span data-ends-today={fact.endsToday ? "" : undefined}>{` · ${left()}`}</span>}</Show>
            </dd>
          </div>
        )}
      </For>
    </dl>
  );
}

/** A link that no longer opens its share: what happened and what the visitor can do, without a button into nothing. */
export function PublicGone(props: { title: string; text: string }) {
  return (
    <div class="fp-pub-gone">
      <span class="fp-pub-mark" data-tone="quiet" aria-hidden="true">
        <i class="ti ti-link-off" />
      </span>
      <h1>{props.title}</h1>
      <p>{props.text}</p>
    </div>
  );
}

/**
 * The entries of a download link: the way back while a folder is open, its notices, the rows on the card's edges (or
 * one quiet line when the folder is empty), "load more", and on the phone the page's one action under them.
 */
export function PublicEntries(props: {
  label: string;
  loading: boolean;
  open: boolean;
  back: JSX.Element;
  path: string;
  notices: JSX.Element;
  filled: boolean;
  list: JSX.Element;
  empty: string;
  hasMore: boolean;
  more: JSX.Element;
  action: JSX.Element;
}) {
  return (
    <>
      <section class="fp-pub-entries" aria-label={props.label} aria-busy={props.loading ? "true" : undefined}>
        <Show when={props.open}>
          <div class="fp-pub-path">
            {props.back}
            <span>{props.path}</span>
          </div>
        </Show>
        {props.notices}
        <Show when={props.filled} fallback={<p class="fp-pub-empty">{props.empty}</p>}>
          <div class="fp-pub-bleed">{props.list}</div>
        </Show>
        <Show when={props.hasMore}>
          <div class="fp-pub-more">{props.more}</div>
        </Show>
      </section>
      {/* the phone: the one action under the entries, across the column */}
      <div class="fp-pub-down">{props.action}</div>
    </>
  );
}

/** The password of a protected share: the field on the name's edge, then the one action at its end. */
export function PublicPasswordForm(props: { onSubmit: (event: SubmitEvent) => void; field: JSX.Element; submit: JSX.Element }) {
  return (
    <form class="fp-pub-form" onSubmit={(event) => props.onSubmit(event)}>
      {props.field}
      <div class="fp-pub-foot">{props.submit}</div>
    </form>
  );
}

/** The one place of an inbox to choose files, which also shows when files are dragged over the page. */
export function PublicDrop(props: { dropping: boolean; choose: JSX.Element; text: string; input: JSX.Element }) {
  return (
    <div class="fp-pub-drop" data-dropping={props.dropping ? "" : undefined}>
      <i class="ti ti-cloud-upload" aria-hidden="true" />
      {props.choose}
      <span>{props.text}</span>
      {props.input}
    </div>
  );
}

/** A quiet line of the page, such as who sees the uploads of an inbox. */
export function PublicHint(props: { text: string }) {
  return <p class="fp-pub-hint">{props.text}</p>;
}

/** A titled list of names on the card's edges, with "load more" under it while there is more. */
export function PublicNames(props: { title: string; list: JSX.Element; hasMore?: boolean; more?: JSX.Element }) {
  return (
    <section class="fp-pub-names" aria-label={props.title}>
      <h2>{props.title}</h2>
      <div class="fp-pub-bleed">{props.list}</div>
      <Show when={props.hasMore}>
        <div class="fp-pub-more">{props.more}</div>
      </Show>
    </section>
  );
}
