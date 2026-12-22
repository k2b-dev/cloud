import { pwaHref, pwaLinks } from "../pwa/pages";
import { chartLinks, collections } from "../showcase/collections";
import ShowcaseCatalog from "../showcase/ShowcaseCatalog.island";
import { chartHref } from "../showcase/traffic";
import { type OutlineItem, UiArticle } from "../showcase/UiArticle";
import { screenLinks, screensHref } from "./screens";
import { topics } from "./topics";

export const overviewTitle = "UI showcase";
export const overviewIntro =
  "Explore the SolidJS components behind Cloud. Try a live example, change its state and take the code with you.";

/** The overview as Markdown, for search and `read_doc`: the featured component, every topic with its parts, every whole screen. */
export const overviewMarkdown = () =>
  [
    `# ${overviewTitle}`,
    "",
    overviewIntro,
    "",
    "Agents: the skill `k2b-ui` says what to use; `read_doc` returns each topic below as Markdown with its code and props.",
    "",
    "## Charts",
    "",
    `[Browse chart types](${chartHref}) or try the [interactive chart gallery](/en/ui/charts).`,
    "",
    "## Browse by topic",
    "",
    ...topics.map((topic) => `- [${topic.parsed.title}](${topic.href}): ${topic.summary} Parts: ${topic.parts.join(", ")}.`),
    "",
    "## PWA",
    "",
    `Explore the [iPad showcase](${pwaHref}) and [touch workflows](${pwaHref}/examples) with sample data.`,
    "",
    "## Examples",
    "",
    ...screenLinks,
    "",
    "## v1",
    "",
    'Find the v1 reference under "Existing". New screens use v2.',
  ].join("\n");

const outline: readonly OutlineItem[] = [
  { id: "featured", title: "Charts" },
  { id: "topics", title: "Browse by topic" },
  { id: "pwa", title: "PWA" },
  { id: "screens", title: "Examples" },
];

/** The start of the UI section, as in the approved mockup: a search, the featured Chart, a tile per topic, the whole screens. */
export const OverviewPage = (props: { search: string }) => (
  <UiArticle
    class="ui-show--overview"
    crumbs={[{ label: "UI", href: "/en/ui" }, { label: "Overview" }]}
    title={overviewTitle}
    lead={overviewIntro}
    outline={outline}
  >
    <ShowcaseCatalog
      topics={collections.map(({ topic, components }) => ({
        slug: topic.slug,
        title: topic.parsed.title,
        href: topic.href,
        keys: [topic.parsed.title, topic.summary, ...topic.parts, ...components.map((c) => c.label)].join(" "),
      }))}
      pages={[
        ...chartLinks.map((link) => ({ ...link, topic: "Charts" })),
        ...pwaLinks,
        ...collections.flatMap(({ components, topic }) =>
          components.map(({ label, href }) => ({ label, href, topic: topic.parsed.title })),
        ),
      ]}
      chartHref={chartHref}
      pwaHref={pwaHref}
      screensHref={screensHref}
      initialQuery={new URLSearchParams(props.search).get("q") ?? ""}
    />
  </UiArticle>
);
