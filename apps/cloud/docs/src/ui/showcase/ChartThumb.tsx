import { Chart, ChartSnapshotView } from "@k2b/ui";
import type { ChartShowcaseExample } from "../demo-sections/charts/examples";
import { resolveDrawing } from "../demo-sections/charts/resolve";
import { ShowcaseBlockPreview } from "../demo-sections/charts/ShowcaseFrame";

/** A thumbnail shows shapes. The values, names and shared styles of the full chart would only make the page heavier. */
const shapes = (svg: string) => svg.replace(/<style>[\s\S]*?<\/style>|<title>[\s\S]*?<\/title>| data-chart-(?:datum|tooltip)="[^"]*"/g, "");

const drawing = (example: ChartShowcaseExample) => {
  const result = resolveDrawing(example.spec);
  if (result.mode === "snapshot")
    return <ChartSnapshotView snapshot={{ ...result.snapshot, svg: shapes(result.snapshot.svg) }} selectedKey={null} onSelect={() => {}} />;
  if (result.mode === "live") return <Chart {...result.props} style={{ height: "15rem" }} />;
  if (result.mode === "block") return <ShowcaseBlockPreview block={result.block} spec={result.spec} />;
  return null;
};

/**
 * The real first example of a chart kind, drawn small. The server draws it; it takes no script and no focus, so an
 * index with every kind stays light.
 */
export const ChartThumb = (props: { example: ChartShowcaseExample }) => (
  <div class="ui-component-sample ui-chart-thumb" aria-hidden="true" inert data-kind={props.example.kind}>
    <div class="k2b-ui">{drawing(props.example)}</div>
  </div>
);
