/**
 * The featured Chart example of the UI showcase: one day of API traffic, sampled every two hours, and the code that
 * draws it. The page, its live example and its Markdown twin for search and `read_doc` all read this file.
 */
/** The Chart page under the UI collection. */
export const chartPath = "/chart";
const uiHome = "/en/ui";
export const chartHref = `${uiHome}${chartPath}`;

export const today = [248, 202, 240, 186, 435, 562, 495, 738, 632, 684, 560, 720, 864] as const;
export const yesterday = [182, 145, 192, 132, 260, 416, 336, 414, 512, 394, 435, 560, 486] as const;

/** The readings as points of a time axis in hours. */
export const readings = (values: readonly number[]) => values.map((y, i) => ({ x: i * 2, y }));

export const trafficStates = ["Data", "Empty", "Error"] as const;
export type TrafficState = (typeof trafficStates)[number];

export type TrafficOptions = { state: TrafficState; compare: boolean; area: boolean; points: boolean };
export const trafficDefaults: TrafficOptions = { state: "Data", compare: true, area: true, points: false };

/** The options in the address, as `?state=empty&compare=0&area=0&points=1`; defaults stay out of it. */
export const trafficFromSearch = (search: string): TrafficOptions => {
  const params = new URLSearchParams(search);
  const state = trafficStates.find((value) => value.toLowerCase() === params.get("state")) ?? trafficDefaults.state;
  const flag = (name: "compare" | "area" | "points") => {
    const value = params.get(name);
    return value === "1" ? true : value === "0" ? false : trafficDefaults[name];
  };
  return { state, compare: flag("compare"), area: flag("area"), points: flag("points") };
};

export const trafficSearch = (options: TrafficOptions) => {
  const params = new URLSearchParams();
  if (options.state !== trafficDefaults.state) params.set("state", options.state.toLowerCase());
  for (const name of ["compare", "area", "points"] as const)
    if (options[name] !== trafficDefaults[name]) params.set(name, options[name] ? "1" : "0");
  const search = params.toString();
  return search ? `?${search}` : "";
};

/** The code of the example in the chosen state, ready to copy. */
export const trafficCode = (options: TrafficOptions) => {
  if (options.state === "Error")
    return `export default function Example(props: { retry: () => void }) {
  return (
    <div role="alert">
      <p>Couldn’t load traffic data</p>
      <button type="button" onClick={props.retry}>Try again</button>
    </div>
  )
}`;
  const empty = options.state === "Empty";
  const data = empty
    ? ""
    : `
const readings = (values: number[]) =>
  values.map((y, i) => ({ x: i * 2, y }))

const today = [${today.join(", ")}]${options.compare ? `\nconst yesterday = [${yesterday.join(", ")}]` : ""}
`;
  const series = empty
    ? "[]"
    : `[
          { label: "Today", data: readings(today) },${options.compare ? '\n          { label: "Yesterday", data: readings(yesterday) },' : ""}
        ]`;
  return `import { Chart } from "@k2b/ui"
${data}
export default function Example() {
  return (
    <div class="k2b-ui">
      <h3>API traffic</h3>
      <p>Requests per minute</p>
      <Chart
        kind="line"
        padding={{ left: 68 }}
        style={{ height: "14rem" }}
        series={${series}}
        xAxis={{
          domain: [0, 24],
          insetEndpointLabels: true,
          format: x => x + "h"
        }}
        yAxis={{ domain: [0, 1000], ticks: 5 }}
        labels={{
          interactiveLine: "API traffic in requests per minute",
          empty: "No readings for this day"
        }}
        legend={true}
        area={${options.area}}
        points={${options.points}}
      />
    </div>
  )
}`;
};

export const lineChartProps = [
  ["series", "One line per series. Each point has numeric `x` and `y` coordinates."],
  ["area", "Fills the space under each line. Off by default."],
  ["points", "Marks individual readings with a ring. Off by default."],
  ["smooth", "Draws curves by default. Set it to `false` for straight segments."],
  ["labels.empty", "Sets the message when the series has no readings."],
] as const;

export const chartLead = "Plot a series as responsive SVG. Hover, tap or use the arrow keys to inspect each reading.";
export const chartExplain =
  "Load @k2b/ui/global.css once in your app’s stylesheet. The example uses readings taken every two hours. If you change the interval, update the time axis too.";
export const chartStates =
  "Pass an empty series when the request succeeds with no readings. If the request fails, keep the error and retry action in your application so the reader can tell the difference.";

/** The Chart page in Markdown, for search, `read_doc` and llms.txt: the same sections and the default code. */
export const chartMarkdown = () =>
  [
    "# Chart examples",
    "",
    chartLead,
    "",
    "## Live example",
    "",
    "A day of API traffic in requests per minute, today against yesterday. Switch the state between data, an empty day and a failed request; turn the comparison, the filled area and the points on or off.",
    "",
    "## Code",
    "",
    "```tsx",
    trafficCode(trafficDefaults),
    "```",
    "",
    chartExplain,
    "",
    "## Line chart props",
    "",
    "| Prop | What it controls |",
    "| --- | --- |",
    ...lineChartProps.map(([prop, text]) => `| \`${prop}\` | ${text} |`),
    "",
    "## Empty and error states",
    "",
    chartStates,
    "",
    "## Related examples",
    "",
    `- [Line charts and forecasts](${uiHome}/charts/line)`,
    `- [All chart types](${uiHome}/charts)`,
  ].join("\n");
