import { solidPage } from "@k2b/fibel/solid";
import { fibelHtml } from "../ssr";
import { ChartDashboardPage, ChartKindPage, ChartsOverviewPage } from "./ChartsShowcase";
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
import { ChartIndex, chartIndexMarkdown, chartKindMarkdown } from "./showcase/ChartIndex";
import { ChartPage, chartMarkdown, chartPath } from "./showcase/ChartPage";
import { ComponentDetail, TopicExamples } from "./showcase/ComponentPages";
import {
  collections,
  componentLinks,
  examplesMarkdown,
  existingSection,
  gallerySection,
  screenTopic,
  uiSection,
} from "./showcase/collections";
import { FormIndex } from "./showcase/FormIndex";
import { formSampleMarkdown } from "./showcase/form-source";
import { UiArticle, uiHome } from "./showcase/UiArticle";
import v2GettingStartedMarkdown from "./topics/getting-started.md" with { type: "text" };
import { OverviewPage, overviewIntro, overviewMarkdown, overviewTitle } from "./topics/OverviewPage";
import { screenIndex, screenLinks, screens, screensPath } from "./topics/screens";
import { Blocks, MarkdownArticle, TopicPage } from "./topics/TopicPage";
import { parseTopic } from "./topics/topic-markdown";
import { v1PageMarkdown } from "./topics/v1-pointers";
import { UiCatalogOverview, UiComponentShowcase } from "./UiCatalogPage";
import { V2RulesPage } from "./V2RulesPage";
import { demoScreens } from "./v2/V2DemoPage";

/** The folded area of the v1 pages, until v1 is removed (concept F3). */
export const v1Section = existingSection;
const gettingStarted = parseTopic(v2GettingStartedMarkdown);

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
      "The layout rules of @k2b/ui v2, each with an excerpt of the approved mockup and the check that holds it. Provisional until the maintainer approves v2.",
    section: "Start",
    order: 3,
    layout: "full",
    component: ({ page }) => <V2RulesPage title={page.meta.title} description={page.meta.description} />,
  }),
  solidPage({
    html: fibelHtml,
    collection: "ui",
    path: chartPath,
    title: "Charts",
    description: "Browse chart types, then open a live example with data, code and options.",
    section: uiSection,
    order: 10,
    layout: "full",
    content: chartIndexMarkdown,
    component: () => <ChartIndex />,
  }),
  solidPage({
    html: fibelHtml,
    collection: "ui",
    path: `${chartPath}/examples`,
    title: "Chart examples",
    description: "Explore a day of API traffic and two complete dashboards.",
    section: uiSection,
    order: 100,
    layout: "full",
    content: chartMarkdown(),
    component: ({ request }) => <ChartPage search={new URL(request.url).search} />,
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
        component: (context) =>
          topic.slug === "forms-and-input" ? (
            <FormIndex collection={collection} context={context} />
          ) : (
            <TopicPage topic={topic} collection={collection} context={context} />
          ),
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
          content: part.form ? formSampleMarkdown(part.form, part.markdown) : part.markdown,
          component: (context) => <ComponentDetail part={part} collection={collection} context={context} />,
        }),
      ),
      solidPage({
        html: fibelHtml,
        collection: "ui",
        path: `${topic.path}/examples`,
        title: `${topic.parsed.title} examples`,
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
      "## Recipes",
      screenLinks.join("\n"),
      "## App demos",
      demoScreens.map(({ title, href, description }) => `- [${title}](${href}) — ${description}`).join("\n"),
    ].join("\n\n"),
    component: () => (
      <UiArticle
        title={screenIndex.title}
        lead={screenIndex.lead}
        crumbs={[{ label: "UI", href: uiHome }, { label: screenIndex.title }]}
        outline={[
          { id: "recipes", title: "Recipes" },
          { id: "v2-demo-screens", title: "App demos" },
        ]}
      >
        <h2 id="recipes">Recipes</h2>
        <nav class="ui-screen-links" aria-label="Screen recipes">
          {screens.map(({ title, href, recipe }) => (
            <a id={recipe} href={href}>
              {title}
            </a>
          ))}
        </nav>
        <h2 id="v2-demo-screens">App demos</h2>
        <p>Open a full-size app and turn on “Bausteine zeigen” to inspect its components.</p>
        <nav class="ui-screen-links" aria-label="App demos">
          {demoScreens.map(({ title, href, description, mockup }) => (
            <a href={href}>
              <span lang="de">{title}</span>
              <small>
                {description} {mockup && <code>{mockup}</code>}
              </small>
            </a>
          ))}
        </nav>
      </UiArticle>
    ),
  }),
  ...screens.map((screen, index) => {
    const { owner, notes } = screenTopic(screen);
    return solidPage({
      html: fibelHtml,
      collection: "ui",
      path: screen.path,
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
    path: "/charts",
    title: "Chart gallery",
    navTitle: "All charts",
    description: "A showcase of every chart kind, grouped by the question it answers, with live states, code and options.",
    section: gallerySection,
    order: 50,
    layout: "full",
    component: ({ page }) => <ChartsOverviewPage locale={page.locale.code} />,
  }),
  ...chartShowcaseKinds.map((kind, index) =>
    solidPage({
      html: fibelHtml,
      collection: "ui",
      path: `/charts/${kind.slug}`,
      title: kind.title,
      description: kind.summary,
      section: uiSection,
      content: chartKindMarkdown(kind),
      order: 51 + index,
      layout: "full",
      component: ({ page }) => <ChartKindPage locale={page.locale.code} kind={kind.kind} />,
    }),
  ),
  ...showcaseDashboards.map((dashboard, index) =>
    solidPage({
      html: fibelHtml,
      collection: "ui",
      path: `/charts/dashboards/${dashboard.slug}`,
      title: `${dashboard.title} dashboard`,
      navTitle: `Dashboard: ${dashboard.title}`,
      description: dashboard.summary,
      section: gallerySection,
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
