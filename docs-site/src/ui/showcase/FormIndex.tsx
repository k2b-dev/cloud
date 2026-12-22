import type { FibelCustomPageRenderContext } from "@k2b/fibel";
import { createComponent, For } from "solid-js";
import { Blocks, Section } from "../topics/TopicPage";
import type { Collection } from "./collections";
import { type FormName, formGroups } from "./form-groups";
import * as demos from "./form-samples";
import { formSamples } from "./form-source";
import { Icon } from "./icons";
import { componentsHref, UiArticle, uiHome } from "./UiArticle";

// The inert examples are rendered once, on the server. A single link covers each tile.
// No form island, menu behaviour or image input is mounted until the reader opens that control.
const Thumbnail = (props: { name: FormName; href: string }) => (
  <div class="ui-component-card">
    <div class="ui-component-sample" inert aria-hidden="true">
      <div class="k2-ui ui-form-sample" data-control={props.name}>
        {createComponent(demos[formSamples(props.name)[0].name], {})}
      </div>
    </div>
    <a class="ui-show__caption" href={props.href}>
      {props.name}
      <Icon name="arrow" />
    </a>
  </div>
);

export function FormIndex(props: { collection: Collection; context: FibelCustomPageRenderContext }) {
  const { topic, components, examples, examplesHref } = props.collection;
  const render = (text: string) => props.context.fibel.services.renderMarkdown(text, props.context.page, props.context.fibel);
  const parts = topic.parsed.sections.find((section) => section.kind === "parts");
  const notes = parts?.subsections.filter((part) => !part.blocks.some((block) => block.kind === "props")) ?? [];
  const guide = topic.parsed.sections.filter(
    (section) => section.kind !== "parts" && !section.blocks.some((block) => block.kind === "example"),
  );
  const headings = topic.parsed.sections.flatMap((section) =>
    section.blocks.flatMap((block) => {
      if (block.kind !== "example") return [];
      const id = render(`## ${section.heading}`).match(/<h2[^>]*\sid="([^"]+)"/)?.[1];
      return [{ recipe: block.example.recipe, id: id === block.example.recipe ? undefined : id }];
    }),
  );
  return (
    <UiArticle
      title={topic.parsed.title}
      class="ui-show--wide"
      crumbs={[{ label: "UI", href: uiHome }, { label: "Components", href: componentsHref }, { label: topic.parsed.title }]}
      lead="Choose a control to try it, switch variants and copy the code."
      outline={[...formGroups, { id: "examples", title: "Examples" }, { id: "guide", title: "Form guide" }]}
    >
      <div id="parts" />
      <For each={formGroups}>
        {(group) => (
          <>
            <h2 id={group.id}>{group.title}</h2>
            <div class="ui-component-grid ui-form-grid">
              <For each={group.names}>{(name) => <Thumbnail name={name} href={components.find((part) => part.form === name)!.href} />}</For>
            </div>
          </>
        )}
      </For>
      <h2 id="examples">Examples</h2>
      <nav class="ui-part-index" aria-label="Form examples">
        <For each={examples}>
          {(screen) => (
            <span id={screen.recipe}>
              <a id={headings.find((entry) => entry.recipe === screen.recipe)?.id} href={screen.href}>
                {screen.title}
              </a>
            </span>
          )}
        </For>
        <a href={examplesHref}>
          All form examples <Icon name="arrow" />
        </a>
      </nav>
      <h2 id="guide">Form guide</h2>
      <div class="ui-topic__prose fibel-prose" innerHTML={render(topic.parsed.lead)} />
      <For each={notes}>
        {(part) => (
          <>
            <h3>{part.heading}</h3>
            <Blocks blocks={part.blocks} render={render} />
          </>
        )}
      </For>
      <For each={guide}>{(section) => <Section section={section} heading={render(`## ${section.heading}`)} render={render} />}</For>
    </UiArticle>
  );
}
