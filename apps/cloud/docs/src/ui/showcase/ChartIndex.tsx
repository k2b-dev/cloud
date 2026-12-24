import { For } from "solid-js";
import { showcaseDashboards } from "../demo-sections/charts/dashboards";
import { chartShowcaseKinds, chartShowcaseQuestions } from "../demo-sections/charts/examples";
import { ChartThumb } from "./ChartThumb";
import { chartHref } from "./collections";
import { Icon } from "./icons";
import { componentsHref, UiArticle, uiHome } from "./UiArticle";

const groups = chartShowcaseQuestions.map((question) => ({
  ...question,
  kinds: chartShowcaseKinds.filter((kind) => kind.question === question.id),
}));

const chartIntro = "Pick the question your data answers. Each chart opens with live examples, its code and its options.";
const referenceHref = `${uiHome}/content/charts`;

export const chartIndexMarkdown = [
  "# Charts",
  chartIntro,
  ...groups.flatMap((group) => [
    `## ${group.title}`,
    group.kinds.map((kind) => `- [${kind.title}](${chartHref}/${kind.slug}) — ${kind.summary}`).join("\n"),
  ]),
  "## Dashboards",
  showcaseDashboards.map((item) => `- [${item.title}](${chartHref}/dashboards/${item.slug}) — ${item.summary}`).join("\n"),
  `Props, inspection and exploration in detail: [Chart reference](${referenceHref})`,
].join("\n\n");

export const ChartIndex = () => (
  <UiArticle
    title="Charts"
    class="ui-show--wide"
    lead={chartIntro}
    crumbs={[{ label: "UI", href: uiHome }, { label: "Components", href: componentsHref }, { label: "Charts" }]}
    outline={[...groups, { id: "dashboards", title: "Dashboards" }]}
  >
    <For each={groups}>
      {(group) => (
        <>
          <h2 id={group.id}>{group.title}</h2>
          <p class="ui-chart-question">{group.question}</p>
          <div class="ui-component-grid">
            <For each={group.kinds}>
              {(kind) => (
                <div class="ui-component-card">
                  <ChartThumb example={kind.examples[0]!} />
                  <a class="ui-show__caption" href={`${chartHref}/${kind.slug}`}>
                    {kind.title}
                    <Icon name="arrow" />
                  </a>
                </div>
              )}
            </For>
          </div>
        </>
      )}
    </For>
    <h2 id="dashboards">Dashboards</h2>
    <p class="ui-chart-question">How do charts, key figures and tables work together?</p>
    <nav class="ui-screen-links" aria-label="Dashboards">
      <For each={showcaseDashboards}>
        {(item) => (
          <a href={`${chartHref}/dashboards/${item.slug}`}>
            {item.title}
            <small>{item.summary}</small>
          </a>
        )}
      </For>
    </nav>
    <p>
      Props, inspection and exploration in detail: <a href={referenceHref}>Chart reference</a>.
    </p>
  </UiArticle>
);
