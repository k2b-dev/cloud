import { For, Show } from "solid-js";
import type { CodeOwnerPages } from "../../../contracts/code-owner-pages";
import type { CodePageData } from "../data";
import { pageTitle } from "../launch";
import type { CodeProjectText } from "./CodeProject";

/**
 * A resource's Code the person may not see (mockup cloud-dev/code-ueberall v4, `noAccessPage`): the head with the Code's
 * name, its place and how many pages they may open; who can give them Edit; and those pages with their path and
 * "Open". Everything shown comes from the owner's navigation links, which Core authorizes for this person; a fact
 * Core does not tell them (whether the automations run) stays out. Without an answer from Core the pages stay out too.
 */
export function CodeProjectHidden(props: {
  data: CodePageData;
  text: CodeProjectText;
  pages: CodeOwnerPages | null;
  /** The head's name and context line, as a ready Code's head writes them. */
  name: string;
  place: string;
}) {
  const v = props.text.v;
  const listed = () => props.pages?.pages ?? [];
  // No pages for this person: no count either, since "0" would claim the Code has none.
  const count = () => (props.pages && listed().length > 0 ? `${listed().length}${props.pages.hasMore ? "+" : ""}` : null);
  return (
    <div class="cp" data-state="hidden">
      <header class="cp-head cp-head-alone">
        <div class="cp-top">
          <div class="cp-title">
            <h1 title={props.name}>{props.name}</h1>
            <p class="cp-place">{props.place}</p>
          </div>
        </div>
        <Show when={count()}>
          {(pages) => (
            <dl class="cp-facts">
              <div>
                <dt>{v().factPages}</dt>
                <dd>{pages()}</dd>
              </div>
            </dl>
          )}
        </Show>
      </header>
      <CodeProjectHiddenBody data={props.data} text={props.text} pages={props.pages} />
    </div>
  );
}

/** Who can give Edit, and the pages the person may open: also the overview of an app that keeps its own tabs. */
export function CodeProjectHiddenBody(props: { data: CodePageData; text: CodeProjectText; pages: CodeOwnerPages | null }) {
  const v = props.text.v;
  const listed = () => props.pages?.pages ?? [];
  const count = () => `${listed().length}${props.pages?.hasMore ? "+" : ""}`;
  return (
    <>
      <div class="cp-lock">
        <span class="cp-lock-ic">
          <i class="ti ti-lock" aria-hidden="true" />
        </span>
        <div>
          <h2>{v().hiddenTitle}</h2>
          <p>{v().hiddenWho({ name: props.data.owner.title })}</p>
        </div>
      </div>
      <Show when={listed().length > 0}>
        <section class="cp-sec cp-hidden-pages">
          <h2>
            {v().hiddenPages} <span class="cp-c">{count()}</span>
          </h2>
          <table class="cp-t">
            <tbody>
              <For each={listed()}>
                {(page) => (
                  <tr>
                    <td class="cp-ttl">{pageTitle(page, props.text)}</td>
                    <td class="cp-end cp-mono cp-path cp-hide-phone">{page.path}</td>
                    <td class="cp-end cp-open">
                      <a class="cp-tact" href={page.href}>
                        <i class="ti ti-arrow-up-right" aria-hidden="true" />
                        {v().open}
                      </a>
                    </td>
                  </tr>
                )}
              </For>
            </tbody>
          </table>
        </section>
      </Show>
    </>
  );
}
