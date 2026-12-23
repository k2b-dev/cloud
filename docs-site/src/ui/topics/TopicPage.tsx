import type { FibelCustomPageRenderContext } from "@k2b/fibel";
import { For, type JSX, Match, Show, Switch } from "solid-js";
import { ComponentGrid } from "../showcase/ComponentGrid";
import type { Collection } from "../showcase/collections";
import FitPictures from "../showcase/FitPictures.island";
import { type Crumb, componentsHref, type OutlineItem, UiArticle, uiHome } from "../showcase/UiArticle";
import Example from "./Example.island";
import { Props } from "./Props";
import {
  detailsHeading,
  exampleStates,
  type ParsedTopic,
  recipeFile,
  type TopicBlock,
  type TopicSection,
  type TopicSubsection,
} from "./topic-markdown";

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
          {(prose) => <div class="ui-topic__prose fibel-prose" innerHTML={props.render(prose().text.replace(detailsHeading, ""))} />}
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
          <div class="ui-topic__columns">
            <For each={props.section.subsections}>
              {(sub) => (
                <div class="ui-topic__column" data-side={sub.heading === "Do" ? "do" : sub.heading === "Don't" ? "dont" : undefined}>
                  <h3>
                    <Show when={sub.heading === "Do" || sub.heading === "Don't"}>
                      <i class={sub.heading === "Do" ? "ti ti-check" : "ti ti-x"} aria-hidden="true" />
                    </Show>
                    {sub.heading}
                  </h3>
                  <Blocks blocks={sub.blocks} render={props.render} />
                </div>
              )}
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
  /** Headings of the intro and of the children, for "On this page". */
  before?: readonly OutlineItem[];
  outline?: readonly OutlineItem[];
  /** Parts without a page of their own; they stand before the rules. */
  notes?: readonly TopicSubsection[];
  intro?: JSX.Element;
  children?: JSX.Element;
}) => {
  const render: Render = (markdown) => props.context.fibel.services.renderMarkdown(markdown, props.context.page, props.context.fibel);
  const sections = props.parsed.sections.map((section) => {
    const html = headingHtml(render, section.heading);
    return { section, html, id: headingId(html) };
  });
  const rules = sections.findIndex(({ section }) => section.kind === "missing" || section.kind === "rules" || section.kind === "next");
  const outline = [
    ...(props.before ?? []),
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
      <For each={sections}>
        {({ section, html }, index) => (
          <>
            <Show when={index() === rules}>
              <For each={props.notes}>{(part) => <Note part={part} render={render} />}</For>
            </Show>
            <Section section={section} heading={html} render={render} />
          </>
        )}
      </For>
      {props.children}
    </UiArticle>
  );
};

/** Guidance on a part that has no page of its own, because it is no component. */
const Note = (props: { part: TopicSubsection; render: Render }) => (
  <section class="ui-topic__section">
    <div class="ui-topic__heading fibel-prose" innerHTML={headingHtml(props.render, props.part.heading)} />
    <Blocks blocks={props.part.blocks} render={props.render} />
  </section>
);

/** One topic page: its components as live pictures, then how they work together; "in work" while it is a stub. */
export const TopicPage = (props: { collection: Collection; context: FibelCustomPageRenderContext }) => {
  const { topic, components, groups, examplesHref } = props.collection;
  const parts = topic.parsed.sections.find((section) => section.kind === "parts")?.subsections ?? [];
  return (
    <MarkdownArticle
      parsed={{ ...topic.parsed, sections: topic.parsed.sections.filter((section) => section.kind !== "parts") }}
      context={props.context}
      crumbs={[{ label: "UI", href: uiHome }, { label: "Components", href: componentsHref }, { label: topic.parsed.title }]}
      before={groups.map(({ id, title }) => ({ id, title }))}
      intro={
        <>
          <For each={groups}>
            {(group) => (
              <>
                <h2 id={group.id}>{group.title}</h2>
                <ComponentGrid components={components.filter((part) => group.names.includes(part.label))} />
              </>
            )}
          </For>
          <FitPictures />
          <nav class="ui-part-index" aria-label="Examples of this topic">
            <a href={examplesHref}>
              All examples of this topic <i class="ti ti-arrow-right" aria-hidden="true" />
            </a>
          </nav>
        </>
      }
      badge={
        <Show when={topic.parsed.front.status === "stub"}>
          <span class="ui-topic__chip">in work</span>
        </Show>
      }
      notes={parts.filter((part) => !part.blocks.some((block) => block.kind === "props"))}
    />
  );
};
