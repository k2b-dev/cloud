import type { SidebarBranch } from "../../../plugins/app-navigation";
import { chartShowcaseKinds } from "../demo-sections/charts/examples";
import { v2Props } from "../topics/build-results";
import type { RecipeName } from "../topics/recipes";
import { screens } from "../topics/screens";
import { propsMarkdown, type TopicSubsection } from "../topics/topic-markdown";
import { type Topic, topics } from "../topics/topics";
import { type FormName, formGroups, formVariants } from "./form-groups";
import { chartHref } from "./traffic";

export const uiSection = "Components";
export const existingSection = "Existing";
export const gallerySection = "Chart gallery";
export const pwaSection = "PWA";
export const uiFolded = [uiSection, pwaSection, gallerySection, existingSection];

export const chartLinks = chartShowcaseKinds.map(({ slug, title }) => ({ label: title, href: `/en/ui/charts/${slug}` }));
export const chartExamplesHref = `${chartHref}/examples`;

// Most examples already live in the topic's Markdown. These screens only appear in the directory.
const moreExamples: Record<string, RecipeName[]> = {
  "lists-and-tables": ["conversations", "mail"],
  "forms-and-input": ["form-head-action"],
  "record-and-detail": ["detail-sheet"],
  content: ["public-page"],
};

const topicExamples = (topic: Topic) => {
  const recipes = new Set(
    topic.parsed.sections
      .flatMap((section) => [...section.blocks, ...section.subsections.flatMap((sub) => sub.blocks)])
      .flatMap((block) => (block.kind === "example" ? [block.example.recipe] : [])),
  );
  for (const recipe of moreExamples[topic.slug] ?? []) recipes.add(recipe);
  return [...recipes].map((recipe) => {
    const screen = screens.find((screen) => screen.recipe === recipe);
    if (!screen) throw new Error(`Missing screen page for ${recipe}`);
    return screen;
  });
};

// The section name is the public component name. Guidance without a props declaration stays on the topic.
const partSlug = (heading: string) =>
  heading
    .replace(/([a-z])([A-Z])/g, "$1-$2")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .toLowerCase();
const component = (topic: Topic, part: TopicSubsection, form?: FormName) => {
  const label = form ?? part.heading;
  const variant = form && formVariants.get(form);
  const blocks = part.blocks.filter((block) => block.kind !== "example").filter((block) => !variant || block.kind === "props");
  if (variant) blocks.unshift({ kind: "markdown", text: variant.lead });
  const path = `${topic.path}/${partSlug(label)}`;
  const markdown = [
    `# ${label}`,
    ...blocks.flatMap((block) => (block.kind === "markdown" ? [block.text] : block.names.map((name) => propsMarkdown(v2Props[name]!)))),
    `[Examples](${topic.href}/examples)`,
  ].join("\n\n");
  return { label, form, blocks, href: `/en/ui${path}`, path, markdown };
};
export type ComponentPage = ReturnType<typeof component>;

export const collections = topics.map((topic) => {
  const parts = topic.parsed.sections.find((section) => section.kind === "parts")?.subsections ?? [];
  const components =
    topic.slug === "forms-and-input"
      ? formGroups.flatMap((group) =>
          group.names.map((name) => {
            const part = parts.find((part) => part.heading === (formVariants.get(name)?.component ?? name));
            if (!part) throw new Error(`Missing component documentation for ${name}`);
            return component(topic, part, name);
          }),
        )
      : parts.filter((part) => part.blocks.some((block) => block.kind === "props")).map((part) => component(topic, part));
  const examples = topicExamples(topic);
  return { topic, components, examples, examplesHref: `${topic.href}/examples` };
});
export type Collection = (typeof collections)[number];

export function screenTopic(screen: (typeof screens)[number]) {
  const owner = collections.find((collection) => collection.examples.includes(screen));
  if (!owner) throw new Error(`Missing topic for ${screen.recipe}`);
  const section = owner.topic.parsed.sections.find((section) =>
    section.blocks.some((block) => block.kind === "example" && block.example.recipe === screen.recipe),
  );
  return { owner, notes: section?.blocks.filter((block) => block.kind === "markdown") ?? [] };
}

export const uiBranches: SidebarBranch[] = [
  { href: chartHref, label: "Charts", children: [...chartLinks, { label: "Examples", href: chartExamplesHref }] },
  ...collections.map(({ topic, components, examples, examplesHref }) => ({
    href: topic.href,
    label: topic.parsed.title,
    children: [...components, { label: "Examples", href: examplesHref, related: examples.map((screen) => screen.href) }],
  })),
];

export const componentLinks = (collection: Collection) =>
  collection.components.map(({ label, href }) => `- [${label}](${href})`).join("\n");

export const examplesMarkdown = ({ topic, examples }: Collection) =>
  [`# ${topic.parsed.title} examples`, "", ...examples.map((screen) => `- [${screen.title}](${screen.href})`)].join("\n");
