import type { FibelCustomPageRenderContext } from "@k2b/fibel";
import { For, Show } from "solid-js";
import { screensHref } from "../topics/screens";
import { Blocks } from "../topics/TopicPage";
import type { Collection, ComponentPage } from "./collections";
import FormPreview from "./FormPreview.island";
import { formSamples } from "./form-source";
import { componentsHref, UiArticle, uiHome } from "./UiArticle";

const crumbs = ({ topic }: Collection) => [
  { label: "UI", href: uiHome },
  { label: "Components", href: componentsHref },
  { label: topic.parsed.title, href: topic.href },
];

export const ComponentDetail = (props: { collection: Collection; part: ComponentPage; context: FibelCustomPageRenderContext }) => {
  const part = props.part;
  const render = (text: string) => props.context.fibel.services.renderMarkdown(text, props.context.page, props.context.fibel);
  const prose = part.blocks.filter((block) => block.kind === "markdown");
  const specs = part.blocks.filter((block) => block.kind === "props");
  const samples = part.form && formSamples(part.form);
  return (
    <UiArticle
      title={part.label}
      class="ui-show--wide"
      crumbs={[...crumbs(props.collection), { label: part.label }]}
      outline={[
        ...(samples ? [{ id: "preview", title: "Preview" }] : []),
        { id: "usage", title: "Usage" },
        { id: "props", title: "Props" },
        { id: "examples", title: "Examples" },
      ]}
    >
      <Show when={samples}>
        {(items) => (
          <div id="preview">
            <FormPreview samples={items()} initialVariant={new URL(props.context.request.url).searchParams.get("variant") ?? ""} />
          </div>
        )}
      </Show>
      <h2 id="usage">Usage</h2>
      <Blocks blocks={prose} render={render} />
      <h2 id="props">Props</h2>
      <Blocks blocks={specs} render={render} />
      <h2 id="examples">Examples</h2>
      <ExampleLinks collection={props.collection} />
    </UiArticle>
  );
};

export const ExampleLinks = (props: { collection: Collection }) => (
  <nav class="ui-screen-links" aria-label="Related examples">
    <a href={props.collection.examplesHref}>
      {props.collection.topic.parsed.title} examples <span aria-hidden="true">→</span>
      <small>Try complete screens and copy their SolidJS source.</small>
    </a>
  </nav>
);

export const TopicExamples = (props: { collection: Collection; context: FibelCustomPageRenderContext }) => (
  <UiArticle
    title={`${props.collection.topic.parsed.title} examples`}
    class="ui-show--screen"
    lead="Choose a screen to change its state, try different widths and copy the code."
    crumbs={[...crumbs(props.collection), { label: "Examples" }]}
    outline={[]}
  >
    <nav class="ui-part-index" aria-label="Examples">
      <For each={props.collection.examples}>{(screen) => <a href={screen.href}>{screen.title}</a>}</For>
    </nav>
    <Show when={props.collection.examples[0]}>
      {(screen) => (
        <>
          <h2>{screen().title}</h2>
          <Blocks
            blocks={screen().blocks}
            render={(text) => props.context.fibel.services.renderMarkdown(text, props.context.page, props.context.fibel)}
          />
        </>
      )}
    </Show>
    <a class="ui-show__back" href={screensHref}>
      Browse all examples <span aria-hidden="true">→</span>
    </a>
  </UiArticle>
);
