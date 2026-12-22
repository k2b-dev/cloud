import { solidPage } from "@k2b/fibel/solid";
import { For } from "solid-js";
import directory from "../../../assets/pwa/catalog.json" with { type: "json" };
import { fibelHtml } from "../../ssr";
import { pwaSection } from "../showcase/collections";
import { UiArticle, uiHome } from "../showcase/UiArticle";
import PwaPreview from "./PwaPreview.island";

const { catalog, chapters, flows } = directory;
export const pwaHref = `${uiHome}/pwa`;
const prototype = "Switch components in the menu at the bottom left. All data is fictional.";
const exampleIntro = "Try five workflows with sample data.";
const href = (slug: string) => `${pwaHref}?component=${slug}`;
const flowHref = (name: string) => `${pwaHref}/examples?flow=${name}`;
const guide = `${pwaHref}/components`;

export const pwaLinks = catalog.map(({ title, slug }) => ({ label: title, href: href(slug), topic: pwaSection }));

const componentGuide = [
  "# iPad components",
  prototype,
  ...chapters.flatMap(([id, title]) => [
    `## ${title}`,
    ...catalog.filter((entry) => entry.group === id).map((entry) => `- [${entry.title}](${href(entry.slug)}) — ${entry.reason}`),
  ]),
  `[Implementation notes](${href("bauplan")}) · [Examples](${pwaHref}/examples)`,
].join("\n\n");

function ComponentGuide() {
  return (
    <UiArticle
      title="iPad components"
      class="ui-show--wide"
      lead="Try a touch interaction or check which parts it needs. These German examples are design prototypes."
      crumbs={[{ label: "UI", href: uiHome }, { label: "PWA", href: pwaHref }, { label: "Components" }]}
      outline={chapters.map(([id, title]) => ({ id, title }))}
    >
      <nav class="ui-part-index" aria-label="iPad preview">
        <a href={pwaHref}>iPad showcase</a>
        <a href={href("bauplan")}>Implementation notes</a>
        <a href={`${pwaHref}/examples`}>Examples</a>
      </nav>
      <div lang="de" class="ui-pwa-index">
        <For each={chapters}>
          {([id, title]) => (
            <>
              <h2 id={id}>{title}</h2>
              <div class="ui-pwa-links">
                <For each={catalog.filter((entry) => entry.group === id)}>
                  {(entry) => (
                    <a href={href(entry.slug)}>
                      <strong lang="en">{entry.title}</strong>
                      <span>{entry.reason}</span>
                    </a>
                  )}
                </For>
              </div>
            </>
          )}
        </For>
      </div>
    </UiArticle>
  );
}

function PrototypePage(props: { url: string; examples?: boolean }) {
  const params = new URL(props.url).searchParams;
  const requested = params.get("component");
  const component =
    requested && (requested === "bauplan" || /^detail-(row|person)-[0-9]+$/.test(requested))
      ? requested
      : (catalog.find((item) => item.slug === requested)?.slug ?? "list");
  const flow = flows.find(([name]) => name === params.get("flow"))?.[0] ?? "retouren";
  const src = props.examples ? `/assets/pwa/flows.html#${flow}` : `/assets/pwa/showcase.html#${component}`;
  const title = props.examples ? "iPad examples" : "iPad showcase";
  return (
    <UiArticle
      title={title}
      class="ui-show--screen"
      lead={props.examples ? exampleIntro : prototype}
      outline={[]}
      crumbs={[{ label: "UI", href: uiHome }, { label: "PWA", href: pwaHref }, { label: props.examples ? "Examples" : "Showcase" }]}
    >
      <nav class="ui-part-index" aria-label="iPad preview">
        <a href={guide}>Components</a>
        <a href={props.examples ? pwaHref : `${pwaHref}/examples`}>{props.examples ? "iPad showcase" : "Examples"}</a>
      </nav>
      <PwaPreview
        title={title}
        src={src}
        workflows={props.examples ? flows.map(([key, label]) => ({ key, label, href: flowHref(key) })) : undefined}
      />
    </UiArticle>
  );
}

export const pwaPages = [
  solidPage({
    html: fibelHtml,
    collection: "ui",
    path: "/pwa",
    title: "iPad showcase",
    description: prototype,
    section: pwaSection,
    order: 40,
    layout: "full",
    content: ["# iPad showcase", prototype, `[All ${catalog.length} components](${guide}) · [Examples](${pwaHref}/examples)`].join("\n\n"),
    component: ({ request }) => <PrototypePage url={request.url} />,
  }),
  solidPage({
    html: fibelHtml,
    collection: "ui",
    path: "/pwa/components",
    title: "iPad components",
    navTitle: "Component index",
    description: "Browse the touch controls in the iPad prototype, grouped by task.",
    section: pwaSection,
    order: 41,
    layout: "full",
    content: componentGuide,
    component: () => <ComponentGuide />,
  }),
  solidPage({
    html: fibelHtml,
    collection: "ui",
    path: "/pwa/examples",
    title: "iPad examples",
    navTitle: "Examples",
    description: exampleIntro,
    section: pwaSection,
    order: 42,
    layout: "full",
    content: [
      "# iPad examples",
      exampleIntro,
      ...flows.map(([key, title, , description]) => `- [${title}](${flowHref(key)}) — ${description}`),
    ].join("\n\n"),
    component: ({ request }) => <PrototypePage url={request.url} examples />,
  }),
];
