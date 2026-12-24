import { For, type JSX, Show } from "solid-js";

export type Crumb = { label: string; href?: string };
export type OutlineItem = { id: string; title: string };

/** The start of the UI section and the components heading on it: the targets of every breadcrumb. */
export const uiHome = "/en/ui";
export const componentsHref = `${uiHome}#topics`;

const OutlineLinks = (props: { items: readonly OutlineItem[] }) => (
  <For each={props.items}>{(item) => <a href={`#${item.id}`}>{item.title}</a>}</For>
);

/**
 * One page of the UI showcase, as in the approved mockup: a breadcrumb, the title and its lead, then the page itself.
 * Its sections stand in "On this page" beside the column on a wide screen and folded under the lead on a narrow one.
 * The outline carries Fibel's `fibel-outline` and `fibel-jump` classes, so Fibel's own script marks the section in view
 * and folds the list after a jump; a custom page gets no outline from Fibel itself.
 */
export const UiArticle = (props: {
  crumbs: readonly Crumb[];
  title: string;
  /** The lead as text, or as rendered Markdown when `leadHtml` is set. */
  lead?: string;
  leadHtml?: string;
  /** A short note after the title, such as "in work". */
  badge?: JSX.Element;
  outline: readonly OutlineItem[];
  class?: string;
  children: JSX.Element;
}) => (
  <div class={`ui-show${props.class ? ` ${props.class}` : ""}`} id="top">
    <article class="ui-show__article">
      <nav class="ui-show__crumbs" aria-label="Breadcrumb">
        <For each={props.crumbs}>
          {(crumb, index) => (
            <span>
              <Show when={index() > 0}>
                <span class="ui-show__sep" aria-hidden="true">
                  /
                </span>
              </Show>
              <Show when={crumb.href && index() < props.crumbs.length - 1} fallback={<span aria-current="page">{crumb.label}</span>}>
                <a href={crumb.href}>{crumb.label}</a>
              </Show>
            </span>
          )}
        </For>
      </nav>
      <h1>
        {props.title}
        {props.badge}
      </h1>
      <Show when={props.leadHtml} fallback={<Show when={props.lead}>{(lead) => <p class="ui-show__lead">{lead()}</p>}</Show>}>
        {(html) => <div class="ui-show__lead fibel-prose" innerHTML={html()} />}
      </Show>
      <Show when={props.outline.length > 0}>
        <details class="fibel-jump ui-show__jump">
          <summary>On this page</summary>
          <nav aria-label="On this page">
            <OutlineLinks items={props.outline} />
          </nav>
        </details>
      </Show>
      {props.children}
    </article>
    <Show when={props.outline.length > 0}>
      <aside class="ui-show__aside" aria-label="On this page">
        <nav class="fibel-outline">
          <strong>On this page</strong>
          <OutlineLinks items={props.outline} />
        </nav>
        <a class="ui-show__top" href="#top">
          <span aria-hidden="true">↑</span> Back to top
        </a>
      </aside>
    </Show>
  </div>
);
