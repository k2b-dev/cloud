import { solidPage } from "@k2b/fibel/solid";
import { For } from "solid-js";
import directory from "../../../assets/pwa/catalog.json" with { type: "json" };
import { fibelHtml } from "../../ssr";
import { pwaSection } from "../showcase/collections";
import { UiArticle, uiHome } from "../showcase/UiArticle";
import { pwaSource } from "../topics/build-results";
import PwaPreview from "./PwaPreview.island";
import { sceneName } from "./scene";

const { catalog, chapters, flows } = directory;
export const pwaHref = `${uiHome}/pwa`;
const intro = "Switch components in the bottom-left menu or open Code to see how to build them. All data is fictional.";
const exampleIntro = "Try five workflows with sample data. Access checks and server replies are simulated.";
const href = (slug: string) => `${pwaHref}?component=${slug}`;
const flowHref = (name: string) => `${pwaHref}/examples?flow=${name}`;
const guide = `${pwaHref}/components`;

export const pwaLinks = catalog.map(({ title, slug }) => ({ label: title, href: href(slug), topic: pwaSection }));

const componentGuide = [
  "# iPad components",
  intro,
  ...chapters.flatMap(([id, title]) => [
    `## ${title}`,
    ...catalog.filter((entry) => entry.group === id).map((entry) => `- [${entry.title}](${href(entry.slug)}) — ${entry.reason}`),
  ]),
  `[Implementation notes](${href("implementation")}) · [Examples](${pwaHref}/examples)`,
].join("\n\n");

function ComponentGuide() {
  return (
    <UiArticle
      title="iPad components"
      class="ui-show--wide"
      lead="Try a touch interaction and explore the Solid components behind it."
      crumbs={[{ label: "UI", href: uiHome }, { label: "PWA", href: pwaHref }, { label: "Components" }]}
      outline={chapters.map(([id, title]) => ({ id, title }))}
    >
      <nav class="ui-part-index" aria-label="iPad preview">
        <a href={pwaHref}>iPad showcase</a>
        <a href={href("implementation")}>Implementation notes</a>
        <a href={`${pwaHref}/examples`}>Examples</a>
      </nav>
      <div class="ui-pwa-index">
        <For each={chapters}>
          {([id, title]) => (
            <>
              <h2 id={id}>{title}</h2>
              <div class="ui-pwa-links">
                <For each={catalog.filter((entry) => entry.group === id)}>
                  {(entry) => (
                    <a href={href(entry.slug)}>
                      <strong>{entry.title}</strong>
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

// A scene that shares a file with another scene only adds a reference to the page payload.
function code(examples: Record<string, string>) {
  const sources: Record<string, string> = {};
  for (const key of new Set(Object.values(examples))) {
    if (!pwaSource[key]) throw new Error("Missing iPad example source for " + key);
    sources[key] = pwaSource[key];
  }
  return { examples, sources };
}

const sampleCode = code({
  ...Object.fromEntries(catalog.map((entry) => [entry.slug, entry.code ?? entry.source])),
  implementation: "screen",
  "detail-person": "people",
  "detail-row": "item",
});
const flowCode = code(Object.fromEntries(flows.map(([key]) => [key, key === "order" ? "cafe" : key])));

function PwaPage(props: { url: string; examples?: boolean }) {
  const params = new URL(props.url).searchParams;
  const requested = sceneName(params.get("component") ?? "");
  const component =
    requested && (requested === "implementation" || /^detail-(row|person)-[0-9]+$/.test(requested))
      ? requested
      : (catalog.find((item) => item.slug === requested)?.slug ?? "list");
  const requestedFlow = sceneName(params.get("flow") ?? "");
  const flow = flows.find(([name]) => name === requestedFlow)?.[0] ?? "returns";
  const src = props.examples ? `/assets/pwa/flows.html#${flow}` : `/assets/pwa/showcase.html#${component}`;
  const switchHref = props.examples ? pwaHref : `${pwaHref}/examples`;
  const title = props.examples ? "iPad examples" : "iPad showcase";
  return (
    <UiArticle
      title={title}
      class="ui-show--screen"
      lead={props.examples ? exampleIntro : intro}
      outline={[]}
      crumbs={[{ label: "UI", href: uiHome }, { label: "PWA", href: pwaHref }, { label: props.examples ? "Examples" : "Showcase" }]}
    >
      <nav class="ui-part-index" aria-label="iPad preview">
        <a href={guide}>Components</a>
        <a href={switchHref}>{props.examples ? "iPad showcase" : "Examples"}</a>
      </nav>
      <PwaPreview
        title={title}
        src={src}
        switchHref={switchHref}
        {...(props.examples ? flowCode : sampleCode)}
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
    description: intro,
    section: pwaSection,
    order: 40,
    layout: "full",
    content: ["# iPad showcase", intro, `[All ${catalog.length} components](${guide}) · [Examples](${pwaHref}/examples)`].join("\n\n"),
    component: ({ request }) => <PwaPage url={request.url} />,
  }),
  solidPage({
    html: fibelHtml,
    collection: "ui",
    path: "/pwa/components",
    title: "iPad components",
    navTitle: "Component index",
    description: "Browse the touch controls in the iPad showcase, grouped by task.",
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
    component: ({ request }) => <PwaPage url={request.url} examples />,
  }),
];
