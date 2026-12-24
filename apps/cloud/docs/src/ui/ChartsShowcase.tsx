import { For } from "solid-js";
import ChartDashboard from "./ChartDashboard.island";
import { showcaseDashboards } from "./demo-sections/charts/dashboards";
import { chartShowcaseKind, chartShowcaseKinds, chartShowcaseQuestions } from "./demo-sections/charts/examples";
import { kindGuidance } from "./demo-sections/charts/guidance";
import { ComponentShowcase } from "./showcase/ComponentShowcase";
import { chartJsonMarkdown, chartParts } from "./showcase/chart-description";
import { chartHref } from "./showcase/collections";
import { showcases } from "./showcase/components";
import { componentsHref, UiArticle, uiHome } from "./showcase/UiArticle";
import { Props } from "./topics/Props";

const DashboardLinks = (props: { base: string; current?: string }) => (
  <nav class="ui-charts-dashboards" aria-label="Example dashboards">
    <For each={showcaseDashboards.filter((dashboard) => dashboard.slug !== props.current)}>
      {(dashboard) => (
        <a href={`${props.base}/dashboards/${dashboard.slug}`}>
          <span>{dashboard.eyebrow}</span>
          <strong>{dashboard.title} dashboard</strong>
          <small>{dashboard.summary}</small>
          <i class="ti ti-arrow-right" aria-hidden="true" />
        </a>
      )}
    </For>
  </nav>
);

/** One page per kind: the live example, when to use it, keyboard and screen reader, and its options. */
export function ChartKindPage(props: { locale: string; kind: string; url: string; render: (markdown: string) => string }) {
  const base = `/${props.locale}/ui/charts`;
  const kind = chartShowcaseKind(props.kind)!;
  const question = chartShowcaseQuestions.find((entry) => entry.id === kind.question)!;
  const { useFor, avoidFor, a11y } = kindGuidance(kind);
  const example = `chart-${kind.slug}`;
  const parts = chartParts(kind);
  const related = chartShowcaseKinds.filter((entry) => entry.question === kind.question && entry.kind !== kind.kind);
  return (
    <UiArticle
      title={kind.title}
      class="ui-show--screen ui-show--component"
      lead={showcases[example]!.lead}
      outline={[]}
      crumbs={[
        { label: "UI", href: uiHome },
        { label: "Components", href: componentsHref },
        { label: "Charts", href: chartHref },
        { label: kind.title },
      ]}
    >
      <div class="ui-charts-page">
        <ComponentShowcase slug={example} name={kind.title} parts={parts} url={props.url} />
        <section class="ui-charts-guidance" aria-label="When to use it">
          <div>
            <h2>
              <i class="ti ti-circle-check" aria-hidden="true" /> Use it for
            </h2>
            <ul>
              <For each={useFor}>{(item) => <li>{item}</li>}</For>
            </ul>
          </div>
          <div>
            <h2>
              <i class="ti ti-circle-x" aria-hidden="true" /> Avoid it for
            </h2>
            <ul>
              <For each={avoidFor}>{(item) => <li>{item}</li>}</For>
            </ul>
          </div>
        </section>
        <section class="ui-charts-section" aria-labelledby="charts-a11y">
          <h2 id="charts-a11y">Keyboard and screen reader</h2>
          <ul class="ui-charts-a11y">
            <For each={a11y}>{(item) => <li>{item}</li>}</For>
          </ul>
        </section>
        <section class="ui-charts-section" aria-labelledby="charts-props">
          <h2 id="charts-props">Props</h2>
          <Props of={parts} />
        </section>
        <section class="ui-charts-section" aria-labelledby="charts-json">
          <h2 id="charts-json">As JSON</h2>
          <div class="ui-topic__prose fibel-prose" innerHTML={props.render(chartJsonMarkdown(kind))} />
        </section>
        <section class="ui-charts-section" aria-labelledby="charts-related">
          <h2 id="charts-related">Other ways to answer “{question.question}”</h2>
          <nav class="ui-charts-related" aria-labelledby="charts-related">
            <For each={related}>
              {(entry) => (
                <a href={`${base}/${entry.slug}`}>
                  <strong>{entry.title}</strong>
                  <span>{entry.summary}</span>
                </a>
              )}
            </For>
          </nav>
        </section>
      </div>
    </UiArticle>
  );
}

export function ChartDashboardPage(props: { locale: string; slug: string; title: string; description: string }) {
  const base = `/${props.locale}/ui/charts`;
  return (
    <UiArticle
      title={props.title}
      class="ui-show--screen"
      lead={props.description}
      outline={[]}
      crumbs={[
        { label: "UI", href: uiHome },
        { label: "Components", href: componentsHref },
        { label: "Charts", href: chartHref },
        { label: "Dashboards", href: `${chartHref}#dashboards` },
        { label: props.title },
      ]}
    >
      <div class="ui-charts-page">
        <ChartDashboard slug={props.slug} />
        <section class="ui-charts-more" aria-label="More dashboards">
          <DashboardLinks base={base} current={props.slug} />
        </section>
      </div>
    </UiArticle>
  );
}
