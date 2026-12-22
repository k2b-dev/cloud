import { For, type JSX } from "solid-js";
import { showcaseDashboards } from "../demo-sections/charts/dashboards";
import { type ChartShowcaseKind, chartShowcaseKinds, chartShowcaseQuestions } from "../demo-sections/charts/examples";
import { specToTsx } from "../demo-sections/charts/tsx";
import { chartExamplesHref } from "./collections";
import { Icon } from "./icons";
import { componentsHref, UiArticle, uiHome } from "./UiArticle";

const groups = chartShowcaseQuestions.map((question) => ({
  ...question,
  kinds: chartShowcaseKinds.filter((kind) => kind.question === question.id),
}));

const chartIntro = "Choose a chart to try its controls, inspect the data and copy the code.";
const kindsHref = `${uiHome}/charts`;

export const chartIndexMarkdown = [
  "# Charts",
  chartIntro,
  ...groups.flatMap((group) => [
    `## ${group.title}`,
    group.kinds.map((kind) => `- [${kind.title}](${kindsHref}/${kind.slug}) — ${kind.summary}`).join("\n"),
  ]),
  `[Examples](${chartExamplesHref}) · [Chart gallery](${kindsHref})`,
].join("\n\n");

export const chartKindMarkdown = (kind: ChartShowcaseKind) =>
  [
    `# ${kind.title}`,
    kind.summary,
    ...kind.examples.flatMap((example) => [`## ${example.title}`, example.summary, "```tsx", specToTsx(example.spec), "```"]),
    `[Examples](${chartExamplesHref})`,
  ].join("\n\n");

const accent = "var(--ui-chart-2)";
const shade = "var(--ui-chart-shade)";
const stroke = (d: string, color = "currentColor") => <path d={d} fill="none" stroke={color} stroke-width="2.6" />;
const bars = (values: number[], gap: number, offset = 0) => {
  const width = 126 / values.length;
  return values.map((value, i) => <rect x={17 + width * i} y={71 - value - offset} width={width - gap} height={value} rx={gap ? 2 : 0} />);
};
const matrix = (columns: number, rows: number) => {
  const step = Math.min(132 / columns, 64 / rows);
  return Array.from({ length: columns * rows }, (_, i) => (
    <rect
      x={80 - (step * columns) / 2 + (i % columns) * step}
      y={44 - (step * rows) / 2 + Math.floor(i / columns) * step}
      width={step - 2}
      height={step - 2}
      rx="1.5"
      opacity={0.12 + ((i * 13 + (i % 5) * 7) % 27) / 32}
    />
  ));
};
const dotCloud = (bubbles = false) =>
  [
    [24, 62, 7],
    [37, 44, 5],
    [49, 59, 9],
    [64, 29, 7],
    [68, 47, 5],
    [85, 39, 12],
    [99, 60, 6],
    [110, 26, 8],
    [121, 44, 5],
    [137, 17, 6],
  ].map(([x, y, r], i) => (
    <circle cx={x} cy={y} r={bubbles ? r : 3.2} fill={i % 3 ? "currentColor" : accent} opacity={i % 2 ? 0.94 : 0.65} />
  ));
const line = "M14 60 32 41 48 52 67 22 85 35 100 30 120 44 145 13";

// Decorative silhouettes, like the topic thumbnails. Only the playground loads data and inspection.
const silhouettes: Record<string, () => JSX.Element> = {
  line: () => (
    <>
      {stroke("M14 69 32 61 48 65 67 53 85 56 100 44 120 58 145 37", accent)}
      {stroke(line)}
    </>
  ),
  area: () => (
    <>
      <path d={`${line}V73H14Z`} fill={shade} />
      {stroke(line)}
      <path d="M14 65 32 59 48 63 67 42 85 58 100 50 120 60 145 36V73H14Z" opacity=".7" />
    </>
  ),
  sparkline: () => (
    <>
      {stroke("M13 57 29 49 40 56 51 35 64 41 75 29 86 43 103 39 113 48 128 29 145 23")}
      <circle cx="145" cy="23" r="5" />
    </>
  ),
  calendar: () => matrix(15, 7),
  bar: () => bars([26, 44, 31, 20, 59, 42, 50], 5),
  histogram: () => bars([5, 12, 30, 51, 59, 54, 46, 24, 17, 8, 4], 1),
  pareto: () => (
    <>
      <g fill={shade}>{bars([54, 44, 31, 20, 15, 12, 9], 4)}</g>
      {stroke("M24 50 42 36 60 25 78 19 96 14 114 11 132 9")}
    </>
  ),
  dots: () =>
    [3, 6, 4, 2, 6, 5, 4, 3, 7, 5, 4, 6].map((n, i) =>
      Array.from({ length: n }, (_, j) => <circle cx={25 + 10 * i} cy={71 - 9 * j} r="3.3" opacity={j < 3 ? 0.48 : 1} />),
    ),
  barGauge: () =>
    [82, 53, 110].map((w, i) => (
      <g transform={`translate(18 ${17 + i * 21})`}>
        <rect width="124" height="10" rx="5" fill={shade} />
        <rect width={w} height="10" rx="5" />
      </g>
    )),
  hbar: () =>
    [120, 86, 67, 48].map((w, i) => (
      <g transform={`translate(17 ${11 + i * 17})`}>
        <rect width={w} height="11" rx="2" />
        <rect x={w + 4} width="6" height="11" rx="1" fill={accent} />
      </g>
    )),
  radar: () => (
    <>
      <path d="M80 6 118 34 104 79H56L42 34Z" fill={shade} />
      <path d="M80 17 111 36 91 59 60 74 59 39Z" fill-opacity=".4" stroke="currentColor" stroke-width="2" />
    </>
  ),
  pie: () => (
    <>
      <path d="M78 42V9A33 33 0 1 0 108 58Z" />
      <path d="M81 42V9A33 33 0 0 1 114 42Z" fill={accent} />
      <path d="M84 45H114A35 35 0 0 1 110 56Z" fill={shade} />
    </>
  ),
  donut: () => (
    <g stroke-width="14" fill="none" transform="rotate(-90 80 43)">
      <circle cx="80" cy="43" r="27" stroke={shade} />
      <circle cx="80" cy="43" r="27" stroke="currentColor" stroke-dasharray="84 90" />
      <circle cx="80" cy="43" r="27" stroke={accent} stroke-dasharray="52 120" stroke-dashoffset="-87" />
    </g>
  ),
  treemap: () => (
    <>
      <rect x="22" y="12" width="56" height="63" rx="3" />
      <rect x="81" y="12" width="57" height="34" rx="3" fill={accent} />
      <rect x="81" y="49" width="33" height="26" rx="3" opacity=".6" />
      <rect x="117" y="49" width="21" height="26" rx="3" fill={shade} />
    </>
  ),
  balanceFlow: () => (
    <>
      <path d="M21 21H64L78 35H138V58H78L64 72H21L48 46Z" fill={shade} />
      {stroke("M19 24H51L78 47H138M19 68H51L78 47")}
    </>
  ),
  funnel: () =>
    [126, 93, 65, 41].map((w, i) => <rect x={80 - w / 2} y={12 + i * 16} width={w} height="13" rx="3" opacity={1 - i * 0.17} />),
  sankey: () => (
    <g fill="none" stroke-width="15">
      <path d="M21 25C75 25 82 62 139 62" stroke={accent} opacity=".7" />
      <path d="M21 59C88 59 67 21 139 21" stroke="currentColor" />
      <path d="M21 42C70 42 90 38 139 38" stroke={shade} />
    </g>
  ),
  stateTimeline: () =>
    [42, 80, 54, 96].map((w, i) => (
      <g transform={`translate(16 ${11 + i * 17})`}>
        <rect width={w} height="11" rx="2" fill={i % 2 ? accent : "currentColor"} />
        <rect x={w + 3} width={125 - w} height="11" rx="2" fill={shade} />
      </g>
    )),
  waterfall: () =>
    [
      [71, 42],
      [42, 24],
      [24, 40],
      [40, 14],
      [14, 27],
      [71, 27],
    ].map(([a, b], i) => (
      <rect x={18 + i * 21} width="16" y={Math.min(a, b)} height={Math.abs(b - a)} rx="2" fill={a > b ? "currentColor" : accent} />
    )),
  boxplot: () =>
    [31, 57, 38, 47].map((n, i) => (
      <g transform={`translate(${32 + i * 32} ${n})`}>
        {stroke("M0 -21V21M-5 -21H5M-5 21H5")}
        <rect x="-9" y="-13" width="18" height="26" rx="2" fill={shade} />
        {stroke("M-9 0H9")}
      </g>
    )),
  bubble: () => dotCloud(true),
  scatter: () => dotCloud(),
  heatmap: () => matrix(8, 4),
  map: () => (
    <>
      <path
        d="M18 22 49 10 70 28 58 44 71 52 59 76 48 61 44 45 26 40ZM81 34 101 17 144 25 134 43 117 45 109 59 97 55 92 44Z"
        fill={shade}
      />
      {[
        [41, 29],
        [56, 52],
        [98, 34],
        [125, 30],
      ].map(([cx, cy]) => (
        <circle cx={cx} cy={cy} r="4" />
      ))}
    </>
  ),
  gauge: () => (
    <>
      <path d="M30 64a50 50 0 0 1 100 0" fill="none" stroke={shade} stroke-width="14" />
      <path d="M30 64a50 50 0 0 1 84-37" fill="none" stroke="currentColor" stroke-width="14" />
      {stroke("M80 65 103 39")}
      <circle cx="80" cy="65" r="5" />
    </>
  ),
  balance: () => (
    <>
      {stroke("M17 43H143", shade)}
      <path d="M17 43 44 15 74 43Z" />
      <path d="M74 43 103 70 143 43Z" fill={accent} />
    </>
  ),
  budget: () => (
    <>
      <rect x="19" y="34" width="122" height="18" rx="4" fill={shade} />
      <rect x="19" y="34" width="76" height="18" rx="4" />
      {stroke("M112 23V63", accent)}
    </>
  ),
  flow: () => (
    <>
      <text x="31" y="54" font-size="29" font-weight="600">
        4.8k
      </text>
      {stroke("M103 53 126 30M112 30H126V44", accent)}
    </>
  ),
  stat: () => (
    <>
      <text x="34" y="42" font-size="26" font-weight="600">
        12,498
      </text>
      {stroke("M35 64 51 54 68 58 86 50 99 59 122 48", accent)}
    </>
  ),
  stats: () =>
    [14, 83].map((x, i) => (
      <g transform={`translate(${x} 20)`}>
        <rect width="62" height="46" rx="4" fill={shade} />
        <text x="9" y="28" font-size="18" font-weight="600">
          {i ? "68%" : "2.4k"}
        </text>
      </g>
    )),
  table: () =>
    [72, 53, 35, 51].map((w, i) => (
      <g transform={`translate(20 ${13 + i * 16})`}>
        <rect width="119" height="10" rx="2" fill={shade} />
        <rect width={w} height="10" rx="2" />
      </g>
    )),
};

export const ChartIndex = () => (
  <UiArticle
    title="Charts"
    class="ui-show--wide"
    lead={chartIntro}
    crumbs={[{ label: "UI", href: uiHome }, { label: "Components", href: componentsHref }, { label: "Charts" }]}
    outline={[...groups, { id: "examples", title: "Examples" }]}
  >
    <For each={groups}>
      {(group) => (
        <>
          <h2 id={group.id}>{group.title}</h2>
          <div class="ui-component-grid">
            <For each={group.kinds}>
              {(kind) => (
                <a class="ui-component-card" href={`${kindsHref}/${kind.slug}`}>
                  <span class="ui-component-sample">
                    <svg aria-hidden="true" viewBox="0 0 160 86" fill="currentColor" stroke-linecap="round" stroke-linejoin="round">
                      {silhouettes[kind.kind]?.()}
                    </svg>
                  </span>
                  <span class="ui-show__caption">
                    {kind.title}
                    <Icon name="arrow" />
                  </span>
                </a>
              )}
            </For>
          </div>
        </>
      )}
    </For>
    <h2 id="examples">Examples</h2>
    <nav class="ui-screen-links" aria-label="Chart examples">
      <a href={chartExamplesHref}>API traffic and dashboards</a>
      <a href={kindsHref}>
        Chart gallery<small>Compare live charts by the question they answer.</small>
      </a>
    </nav>
  </UiArticle>
);

export const DashboardExamples = () => (
  <nav class="ui-screen-links" aria-label="Dashboards">
    <For each={showcaseDashboards}>
      {(item) => (
        <a href={`${kindsHref}/dashboards/${item.slug}`}>
          {item.title}
          <small>{item.summary}</small>
        </a>
      )}
    </For>
  </nav>
);
