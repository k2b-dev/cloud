import { For } from "solid-js";
import { DashboardExamples } from "./ChartIndex";
import ChartShowcase from "./ChartShowcase.island";
import { chartHref, chartLead, chartStates, lineChartProps, trafficFromSearch } from "./traffic";
import { componentsHref, type OutlineItem, UiArticle, uiHome } from "./UiArticle";

export { chartHref, chartMarkdown, chartPath } from "./traffic";

const outline: readonly OutlineItem[] = [
  { id: "live", title: "Live example" },
  { id: "code", title: "Code" },
  { id: "props", title: "Line chart props" },
  { id: "states", title: "Empty and error states" },
  { id: "more", title: "Related examples" },
];

/** `code` spans in a sentence of the props table, from its backticks. */
const Words = (props: { text: string }) => (
  <For each={props.text.split(/(`[^`]+`)/)}>{(part) => (part.startsWith("`") ? <code>{part.slice(1, -1)}</code> : part)}</For>
);

/** The featured component of the UI showcase: Chart, live, with its code, props and states. */
export const ChartPage = (props: { search: string }) => (
  <UiArticle
    crumbs={[
      { label: "UI", href: uiHome },
      { label: "Components", href: componentsHref },
      { label: "Charts", href: chartHref },
      { label: "Examples" },
    ]}
    title="Chart examples"
    lead={chartLead}
    outline={outline}
  >
    <h2 id="live">Live example</h2>
    <ChartShowcase initial={trafficFromSearch(props.search)} />
    <h2 id="props">Line chart props</h2>
    <div class="ui-show__table" role="group" aria-labelledby="props" tabIndex={0}>
      <table>
        <thead>
          <tr>
            <th>Prop</th>
            <th>What it controls</th>
          </tr>
        </thead>
        <tbody>
          <For each={lineChartProps}>
            {([prop, text]) => (
              <tr>
                <td>
                  <code>{prop}</code>
                </td>
                <td>
                  <Words text={text} />
                </td>
              </tr>
            )}
          </For>
        </tbody>
      </table>
    </div>
    <h2 id="states">Empty and error states</h2>
    <p>{chartStates}</p>
    <h2 id="more">Related examples</h2>
    <DashboardExamples />
    <p class="ui-show__related">
      <a href={`${uiHome}/charts/line`}>
        Line charts and forecasts <span aria-hidden="true">→</span>
      </a>
      <a href={chartHref}>
        All chart types <span aria-hidden="true">→</span>
      </a>
    </p>
    <a class="ui-show__back" href={uiHome}>
      <span aria-hidden="true">←</span> UI showcase
    </a>
  </UiArticle>
);
