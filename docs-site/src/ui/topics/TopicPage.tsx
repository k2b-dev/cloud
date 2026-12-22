import type { FibelCustomPageRenderContext } from "@k2b/fibel";
import { For, type JSX, Match, Show, Switch } from "solid-js";
import type { Collection } from "../showcase/collections";
import { type Crumb, componentsHref, type OutlineItem, UiArticle, uiHome } from "../showcase/UiArticle";
import Example from "./Example.island";
import { Props } from "./Props";
import { exampleStates, type ParsedTopic, recipeFile, type TopicBlock, type TopicSection, type TopicSubsection } from "./topic-markdown";
import type { Topic } from "./topics";

type Render = (markdown: string) => string;

/** Rendered Markdown of one line without its paragraph, for a summary or a note that sets its own label. */
const inline = (render: Render, markdown: string) =>
  render(markdown)
    .trim()
    .replace(/^<p>([\s\S]*)<\/p>$/, "$1");

export const Blocks = (props: { blocks: readonly TopicBlock[]; render: Render; sectionId?: string }) => (
  <For each={props.blocks}>
    {(block) => (
      <Switch>
        <Match when={block.kind === "markdown" && block}>
          {(prose) => <div class="ui-topic__prose fibel-prose" innerHTML={props.render(prose().text)} />}
        </Match>
        <Match when={block.kind === "example" && block}>
          {(found) => {
            const example = found().example;
            const file = recipeFile(example.recipe);
            return (
              <Example
                recipe={example.recipe}
                anchor={props.sectionId === example.recipe ? undefined : example.recipe}
                title={file.about}
                path={file.path}
                source={file.source}
                states={exampleStates(example)}
                height={example.height}
                width={example.width}
              />
            );
          }}
        </Match>
        <Match when={block.kind === "props" && block}>{(found) => <Props of={found().names} />}</Match>
      </Switch>
    )}
  </For>
);

/** A section heading rendered by Fibel, with its anchor id and its copy-link button. */
const headingHtml = (render: Render, text: string) => render(`## ${text}`);
const headingId = (html: string) => html.match(/<h2[^>]*\sid="([^"]+)"/)?.[1];

/** A part in one line; its props fold open beneath it. */
const Part = (props: { part: TopicSubsection; render: Render }) => {
  const line = () => props.part.blocks.find((block) => block.kind === "markdown");
  const rest = () => props.part.blocks.filter((block) => block !== line());
  const summary = (): JSX.Element => (
    <>
      <span class="ui-topic__part-name">{props.part.heading}</span>
      <span
        class="ui-topic__part-line"
        innerHTML={line()?.kind === "markdown" ? inline(props.render, (line() as { text: string }).text) : ""}
      />
    </>
  );
  return (
    <Show when={rest().length > 0} fallback={<div class="ui-topic__part">{summary()}</div>}>
      <details class="ui-topic__part">
        <summary>
          {summary()}
          <span class="ui-topic__part-tag">
            Props
            <i class="ti ti-chevron-down" aria-hidden="true" />
          </span>
        </summary>
        <div class="ui-topic__part-body">
          <Blocks blocks={rest()} render={props.render} />
        </div>
      </details>
    </Show>
  );
};

export const Section = (props: { section: TopicSection; heading: string; render: Render }) => (
  <Switch>
    <Match when={props.section.kind === "missing"}>
      <aside class="ui-topic__missing">
        <i class="ti ti-hourglass" aria-hidden="true" />
        <p>
          <b>{props.section.heading}:</b>{" "}
          <span
            innerHTML={inline(props.render, props.section.blocks.map((block) => (block.kind === "markdown" ? block.text : "")).join(" "))}
          />
        </p>
      </aside>
    </Match>
    <Match when={props.section.kind === "next"}>
      <nav class="ui-topic__next" aria-label="Next topic">
        <span>Next:</span>
        <span
          innerHTML={inline(props.render, props.section.blocks.map((block) => (block.kind === "markdown" ? block.text : "")).join(" "))}
        />
        <i class="ti ti-arrow-right" aria-hidden="true" />
      </nav>
    </Match>
    <Match when={props.section.kind !== "missing" && props.section.kind !== "next"}>
      <section class="ui-topic__section" data-kind={props.section.kind}>
        <div class="ui-topic__heading fibel-prose" innerHTML={props.heading} />
        <Blocks blocks={props.section.blocks} render={props.render} sectionId={headingId(props.heading)} />
        <Show when={props.section.subsections.length > 0}>
          <div class={props.section.kind === "parts" ? "ui-topic__parts" : "ui-topic__columns"}>
            <For each={props.section.subsections}>
              {(sub) =>
                props.section.kind === "parts" ? (
                  <Part part={sub} render={props.render} />
                ) : (
                  <div class="ui-topic__column" data-side={sub.heading === "Do" ? "do" : sub.heading === "Don't" ? "dont" : undefined}>
                    <h3>
                      <Show when={sub.heading === "Do" || sub.heading === "Don't"}>
                        <i class={sub.heading === "Do" ? "ti ti-check" : "ti ti-x"} aria-hidden="true" />
                      </Show>
                      {sub.heading}
                    </h3>
                    <Blocks blocks={sub.blocks} render={props.render} />
                  </div>
                )
              }
            </For>
          </div>
        </Show>
      </section>
    </Match>
  </Switch>
);

/** The sections a reader jumps to: everything but the notes "Not in v2 yet" and "Next". */
const listed = (section: TopicSection) => section.kind !== "missing" && section.kind !== "next";

/**
 * A page of the UI section drawn from its Markdown, in the frame of the UI showcase: breadcrumb, title and lead, then its
 * sections, each in "On this page". `<Example>` and `<Props>` stand where the Markdown names them; search and MCP read
 * the Markdown twin of the same file.
 */
export const MarkdownArticle = (props: {
  parsed: ParsedTopic;
  crumbs: readonly Crumb[];
  badge?: JSX.Element;
  context: FibelCustomPageRenderContext;
  /** Headings the children add, for "On this page". */
  outline?: readonly OutlineItem[];
  intro?: JSX.Element;
  children?: JSX.Element;
}) => {
  const render: Render = (markdown) => props.context.fibel.services.renderMarkdown(markdown, props.context.page, props.context.fibel);
  const sections = props.parsed.sections.map((section) => {
    const html = headingHtml(render, section.heading);
    return { section, html, id: headingId(html) };
  });
  const outline = [
    ...sections.flatMap(({ section, id }) => (listed(section) && id ? [{ id, title: section.heading.replaceAll("`", "") }] : [])),
    ...(props.outline ?? []),
  ];
  return (
    <UiArticle
      class="ui-show--wide"
      crumbs={props.crumbs}
      title={props.parsed.title}
      badge={props.badge}
      leadHtml={render(props.parsed.lead)}
      outline={outline}
    >
      {props.intro}
      <For each={sections}>{({ section, html }) => <Section section={section} heading={html} render={render} />}</For>
      {props.children}
    </UiArticle>
  );
};

/** One topic page, under the components of the UI showcase; "in work" while it is a stub. */
export const TopicPage = (props: { topic: Topic; collection: Collection; context: FibelCustomPageRenderContext }) => (
  <MarkdownArticle
    parsed={props.topic.parsed}
    context={props.context}
    crumbs={[{ label: "UI", href: uiHome }, { label: "Components", href: componentsHref }, { label: props.topic.parsed.title }]}
    intro={
      <nav class="ui-part-index" aria-label="Components in this topic">
        <For each={props.collection.components}>{(part) => <a href={part.href}>{part.label}</a>}</For>
        <a href={props.collection.examplesHref}>
          Examples <i class="ti ti-arrow-right" aria-hidden="true" />
        </a>
      </nav>
    }
    badge={
      <Show when={props.topic.parsed.front.status === "stub"}>
        <span class="ui-topic__chip">in work</span>
      </Show>
    }
  />
);
