import { solidPage } from "@k2b/fibel/solid";
import { fibelHtml } from "../ssr";
import { ChartDashboardPage, ChartKindPage } from "./ChartsShowcase";
import { uiCatalogEntries } from "./catalog";
import focusMarkdown from "./context/focus.md" with { type: "text" };
import v1GettingStartedMarkdown from "./context/getting-started.md" with { type: "text" };
import inputModeMarkdown from "./context/input-mode.md" with { type: "text" };
import motionMarkdown from "./context/motion.md" with { type: "text" };
import v1OverviewMarkdown from "./context/overview.md" with { type: "text" };
import primaryScopeMarkdown from "./context/primary-scope.md" with { type: "text" };
import { showcaseDashboards } from "./demo-sections/charts/dashboards";
import { chartShowcaseKinds } from "./demo-sections/charts/examples";
import PrimaryScopeDemo from "./PrimaryScopeDemo.island";
import { pwaPages } from "./pwa/pages";
import { ChartIndex, chartIndexMarkdown } from "./showcase/ChartIndex";
import { ComponentDetail, TopicExamples } from "./showcase/ComponentPages";
import { chartKindMarkdown } from "./showcase/chart-description";
import {
  chartHref,
  chartPath,
  collections,
  componentLinks,
  examplesMarkdown,
  existingSection,
  screenTopic,
  uiSection,
} from "./showcase/collections";
import { exampleMarkdown } from "./showcase/example-markdown";
import { UiArticle, uiHome } from "./showcase/UiArticle";
import v2GettingStartedMarkdown from "./topics/getting-started.md" with { type: "text" };
import { OverviewPage, overviewIntro, overviewMarkdown, overviewTitle } from "./topics/OverviewPage";
import { screenIndex, screenLink, screens, screensPath } from "./topics/screens";
import { Blocks, MarkdownArticle, TopicPage } from "./topics/TopicPage";
import { parseTopic } from "./topics/topic-markdown";
import { v1PageMarkdown } from "./topics/v1-pointers";
import { UiCatalogOverview, UiComponentShowcase } from "./UiCatalogPage";
import { V2RulesPage } from "./V2RulesPage";

/** The folded area of the v1 pages, until v1 is removed (concept F3). */
export const v1Section = existingSection;
const gettingStarted = parseTopic(v2GettingStartedMarkdown);

/** Every screen under the topic it belongs to. */
const screenGroups = collections.filter(({ examples }) => examples.length > 0);

export const uiPages = [
  ...pwaPages,
  solidPage({
    html: fibelHtml,
    collection: "ui",
    path: "/",
    title: overviewTitle,
    navTitle: "Overview",
    description: overviewIntro,
    section: "Start",
    order: 1,
    layout: "full",
    content: overviewMarkdown(),
    component: ({ request }) => <OverviewPage search={new URL(request.url).search} />,
  }),
  solidPage({
    html: fibelHtml,
    collection: "ui",
    path: "/v1",
    title: "UI components (v1)",
    navTitle: "v1 overview",
    description:
      "A standalone SolidJS component library with accessible interactions, scoped styles, design tokens, and browser and server builds.",
    section: v1Section,
    order: 200,
    layout: "full",
    content: v1OverviewMarkdown,
    component: ({ content, page }) => <UiCatalogOverview title={page.meta.title} documentation={content.html} locale={page.locale.code} />,
  }),
  solidPage({
    html: fibelHtml,
    collection: "ui",
    path: "/v1/getting-started",
    title: "Getting started (v1)",
    navTitle: "v1 getting started",
    description: "Install @k2b/ui, load its scoped styles, customize the theme, and use it in a Solid application.",
    section: v1Section,
    order: 199,
    layout: "full",
    content: v1GettingStartedMarkdown,
    component: ({ content, page }) => (
      <article class="ui-showcase ui-reference-showcase">
        <header class="ui-reference-heading">
          <div class="ui-page-heading">
            <p>@k2b/ui</p>
            <h1>{page.meta.title}</h1>
          </div>
          <p>{page.meta.description}</p>
        </header>
        <section class="ui-reference-body" aria-label="Getting started guide">
          <div class="ui-documentation fibel-prose" innerHTML={content.html} />
        </section>
      </article>
    ),
  }),
  solidPage({
    html: fibelHtml,
    collection: "ui",
    path: "/getting-started",
    title: gettingStarted.title,
    navTitle: "Getting started",
    description: "Opt a page into @k2b/ui/v2, start a screen from a recipe, and check it with the preview script and the rules.",
    section: "Start",
    order: 2,
    layout: "full",
    content: v2GettingStartedMarkdown,
    component: (context) => (
      <MarkdownArticle
        parsed={gettingStarted}
        context={context}
        crumbs={[{ label: "UI", href: uiHome }, { label: gettingStarted.title }]}
      />
    ),
  }),
  solidPage({
    html: fibelHtml,
    collection: "ui",
    path: "/focus",
    title: "Focus rings",
    navTitle: "Focus rings",
    description: "How focus rings stay visible inside clipping containers without moving the layout, and how to style your own.",
    section: v1Section,
    order: 201,
    layout: "full",
    content: focusMarkdown,
    component: ({ content, page }) => (
      <article class="ui-showcase ui-reference-showcase">
        <header class="ui-reference-heading">
          <div class="ui-page-heading">
            <p>@k2b/ui</p>
            <h1>{page.meta.title}</h1>
          </div>
          <p>{page.meta.description}</p>
        </header>
        <section class="ui-reference-body" aria-label="Focus ring guide">
          <div class="ui-documentation fibel-prose" innerHTML={content.html} />
        </section>
      </article>
    ),
  }),
  solidPage({
    html: fibelHtml,
    collection: "ui",
    path: "/motion",
    title: "Motion",
    navTitle: "Motion",
    description: "Shared motion tokens, interaction budgets, and instant reduced motion for CSS and JavaScript.",
    section: v1Section,
    order: 202,
    layout: "full",
    content: motionMarkdown,
    component: ({ content, page }) => (
      <article class="ui-showcase ui-reference-showcase">
        <header class="ui-reference-heading">
          <div class="ui-page-heading">
            <p>@k2b/ui</p>
            <h1>{page.meta.title}</h1>
          </div>
          <p>{page.meta.description}</p>
        </header>
        <section class="ui-reference-body" aria-label="Motion guide">
          <div class="ui-documentation fibel-prose" innerHTML={content.html} />
        </section>
      </article>
    ),
  }),
  solidPage({
    html: fibelHtml,
    collection: "ui",
    path: "/input-mode",
    title: "Input mode",
    navTitle: "Input mode",
    description: "Pointer input modes and keyboard hints without layout changes.",
    section: v1Section,
    order: 203,
    layout: "full",
    content: inputModeMarkdown,
    component: ({ content, page }) => (
      <article class="ui-showcase ui-reference-showcase">
        <header class="ui-reference-heading">
          <div class="ui-page-heading">
            <p>@k2b/ui</p>
            <h1>{page.meta.title}</h1>
          </div>
          <p>{page.meta.description}</p>
        </header>
        <section class="ui-reference-body" aria-label="Input mode guide">
          <div class="ui-documentation fibel-prose" innerHTML={content.html} />
        </section>
      </article>
    ),
  }),
  solidPage({
    html: fibelHtml,
    collection: "ui",
    path: "/primary-scope",
    title: "Primary scope",
    navTitle: "Primary scope",
    description: "Use the AI palette for primary actions, selection, and focus in a scoped area.",
    section: v1Section,
    order: 204,
    layout: "full",
    content: primaryScopeMarkdown,
    component: ({ content, page }) => (
      <article class="ui-showcase ui-reference-showcase">
        <header class="ui-reference-heading">
          <div class="ui-page-heading">
            <p>@k2b/ui</p>
            <h1>{page.meta.title}</h1>
          </div>
        </header>
        <section class="ui-reference-body" aria-label="Primary scope guide">
          <div class="ui-documentation fibel-prose" innerHTML={content.html} />
          <PrimaryScopeDemo />
        </section>
      </article>
    ),
  }),
  solidPage({
    html: fibelHtml,
    collection: "ui",
    path: "/v2/rules",
    title: "Design rules",
    navTitle: "Design rules",
    description:
      "What all v2 screens share: spacing, text sizes, lines and corners. Most of it comes with the components; this page covers what you decide.",
    section: "Start",
    order: 3,
    layout: "full",
    component: ({ page }) => <V2RulesPage title={page.meta.title} description={page.meta.description} />,
  }),
  ...collections.flatMap((collection) => {
    const { topic, components } = collection;
    return [
      solidPage({
        html: fibelHtml,
        collection: "ui",
        path: topic.path,
        title: topic.parsed.title,
        navTitle: topic.parsed.title,
        description: topic.summary,
        section: uiSection,
        order: 10 + topic.number,
        layout: "full",
        content: [topic.markdown, "## Component pages", componentLinks(collection), `[Examples](${collection.examplesHref})`].join("\n\n"),
        component: (context) => <TopicPage collection={collection} context={context} />,
      }),
      ...components.map((part, index) =>
        solidPage({
          html: fibelHtml,
          collection: "ui",
          path: part.path,
          title: part.label,
          description: `${part.label} in ${topic.parsed.title}. Usage, props and examples for @k2b/ui/v2.`,
          section: uiSection,
          order: 2000 + topic.number * 100 + index,
          layout: "full",
          content: [part.markdown, exampleMarkdown(part.slug)].join("\n\n"),
          component: (context) => <ComponentDetail part={part} collection={collection} context={context} />,
        }),
      ),
      solidPage({
        html: fibelHtml,
        collection: "ui",
        path: `${topic.path}/examples`,
        title: `${topic.parsed.title} examples`,
        navTitle: "Examples",
        description: `Complete ${topic.parsed.title.toLowerCase()} examples with layout options and code.`,
        section: uiSection,
        order: 2000 + topic.number * 100 + components.length,
        layout: "full",
        content: examplesMarkdown(collection),
        component: (context) => <TopicExamples collection={collection} context={context} />,
      }),
    ];
  }),
  solidPage({
    html: fibelHtml,
    collection: "ui",
    path: screensPath,
    title: screenIndex.title,
    navTitle: "All examples",
    description: screenIndex.lead,
    section: uiSection,
    order: 30,
    layout: "full",
    content: [
      `# ${screenIndex.title}`,
      screenIndex.lead,
      ...screenGroups.map(({ topic, examples }) => `## ${topic.parsed.title}\n\n${examples.map(screenLink).join("\n")}`),
    ].join("\n\n"),
    component: () => (
      <UiArticle
        title={screenIndex.title}
        lead={screenIndex.lead}
        crumbs={[{ label: "UI", href: uiHome }, { label: screenIndex.title }]}
        outline={screenGroups.map(({ topic }) => ({ id: `${topic.slug}-screens`, title: topic.parsed.title }))}
      >
        {screenGroups.map(({ topic, examples }) => (
          <>
            <h2 id={`${topic.slug}-screens`}>{topic.parsed.title}</h2>
            <nav class="ui-screen-links" aria-label={topic.parsed.title}>
              {examples.map(({ title, href, recipe }) => (
                <a id={recipe} href={href}>
                  {title}
                </a>
              ))}
            </nav>
          </>
        ))}
      </UiArticle>
    ),
  }),
  ...screens.map((screen, index) => {
    const { owner, notes } = screenTopic(screen);
    return solidPage({
      html: fibelHtml,
      collection: "ui",
      path: screen.path,
      navParent: `${owner.topic.path}/examples`,
      title: screen.title,
      description: `${screen.title} — live SolidJS example with sample data, layout options and source code.`,
      section: uiSection,
      order: 31 + index,
      layout: "full",
      content: [screen.markdown, ...notes.map((block) => block.text)].join("\n\n"),
      component: (context) => (
        <UiArticle
          class="ui-show--screen"
          title={screen.title}
          outline={[]}
          crumbs={[
            { label: "UI", href: uiHome },
            { label: owner.topic.parsed.title, href: owner.topic.href },
            { label: "Examples", href: owner.examplesHref },
            { label: screen.title },
          ]}
        >
          <Blocks
            blocks={screen.blocks}
            render={(markdown) => context.fibel.services.renderMarkdown(markdown, context.page, context.fibel)}
          />
          <Blocks blocks={notes} render={(text) => context.fibel.services.renderMarkdown(text, context.page, context.fibel)} />
        </UiArticle>
      ),
    });
  }),
  solidPage({
    html: fibelHtml,
    collection: "ui",
    path: chartPath,
    title: "Charts",
    description: "Every chart kind, grouped by the question it answers, with live examples, code and options.",
    section: uiSection,
    order: 25,
    layout: "full",
    content: chartIndexMarkdown,
    component: () => <ChartIndex />,
  }),
  ...chartShowcaseKinds.map((kind, index) =>
    solidPage({
      html: fibelHtml,
      collection: "ui",
      path: `${chartPath}/${kind.slug}`,
      navParent: chartPath,
      title: kind.title,
      description: kind.summary,
      section: uiSection,
      content: [`# ${kind.title}`, exampleMarkdown(`chart-${kind.slug}`), chartKindMarkdown(kind), `[All charts](${chartHref})`].join(
        "\n\n",
      ),
      order: 51 + index,
      layout: "full",
      component: ({ page, request, fibel }) => (
        <ChartKindPage
          locale={page.locale.code}
          kind={kind.kind}
          url={request.url}
          render={(markdown) => fibel.services.renderMarkdown(markdown, page, fibel)}
        />
      ),
    }),
  ),
  ...showcaseDashboards.map((dashboard, index) =>
    solidPage({
      html: fibelHtml,
      collection: "ui",
      path: `${chartPath}/dashboards/${dashboard.slug}`,
      navParent: chartPath,
      title: `${dashboard.title} dashboard`,
      description: dashboard.summary,
      section: uiSection,
      order: 90 + index,
      layout: "full",
      component: ({ page }) => (
        <ChartDashboardPage
          locale={page.locale.code}
          slug={dashboard.slug}
          title={`${dashboard.title} dashboard`}
          description={dashboard.summary}
        />
      ),
    }),
  ),
  ...uiCatalogEntries.map((entry) =>
    solidPage({
      html: fibelHtml,
      collection: "ui",
      path: `/${entry.section}/${entry.page.slug}`,
      title: entry.page.title,
      description: entry.page.summary,
      navTitle: `${entry.sectionTitle} · ${entry.page.title}`,
      section: v1Section,
      order: 1_000 + entry.order,
      layout: "full",
      content: v1PageMarkdown(entry),
      component: ({ content, page, request }) => (
        <UiComponentShowcase
          title={page.meta.title}
          description={page.meta.description}
          documentation={content.html}
          packageName={entry.packageName}
          section={entry.section}
          slug={entry.page.slug}
          search={new URL(request.url).search}
        />
      ),
    }),
  ),
];
