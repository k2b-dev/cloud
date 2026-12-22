import { DashboardGrid, DashboardSection } from "@k2b/ui";
import { createSignal, For, Show } from "solid-js";
import { showcaseDashboard } from "./demo-sections/charts/dashboards";
import { ShowcaseFrame, type ShowcaseState, showcaseStates } from "./demo-sections/charts/ShowcaseFrame";
import { Preview, PreviewChoice } from "./showcase/Preview";

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
/** Long data lists shortened to their first entries, as the dashboard JSON below the panels shows them. */
const shorten = (value: Json): Json =>
  Array.isArray(value)
    ? value.length > 4
      ? [...value.slice(0, 3).map(shorten), `… ${value.length - 3} more`]
      : value.map(shorten)
    : value !== null && typeof value === "object"
      ? Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, shorten(entry)]))
      : value;

/**
 * A panel's content height: its own, or its phone height where the dashboard grid gives every panel the whole row
 * (600 px or less, measured on the grid like its widths). The phone height is a custom property that a container
 * query sets inside the grid; server and browser write the same value.
 */
const panelHeight = (id: string, height: number, compact = height) =>
  compact === height ? height : `var(--ui-charts-panel-${id}, ${height}px)`;
const compactHeights = (dashboard: NonNullable<ReturnType<typeof showcaseDashboard>>) => {
  const rules = dashboard.sections
    .flatMap((section) => section.panels)
    .filter((panel) => panel.compactHeight !== undefined && panel.compactHeight !== panel.height)
    .map((panel) => `--ui-charts-panel-${panel.id}: ${panel.compactHeight}px;`);
  return rules.length
    ? `@container k2b-dashboard (max-width: 600px) { .ui-charts-dashboard .k2b-dashboard-section { ${rules.join(" ")} } }`
    : "";
};

/** An example dashboard from the catalog mockup, drawn panel by panel from its portable description. */
export default function ChartDashboard(props: { slug: string }) {
  const dashboard = showcaseDashboard(props.slug)!;
  const [state, setState] = createSignal<ShowcaseState>("data");
  const description = () =>
    JSON.stringify(
      shorten({
        title: dashboard.title,
        stats: dashboard.stats,
        sections: dashboard.sections.map((section) => ({
          title: section.title,
          icon: section.icon,
          panels: section.panels.map((panel) => ({ width: panel.width, ...(panel.spec as { [key: string]: Json }) })),
        })),
      } as Json),
      null,
      2,
    );
  return (
    <div class="ui-charts-dashboard k2b-ui">
      <Show when={compactHeights(dashboard)}>{(css) => <style>{css()}</style>}</Show>
      <Preview
        title={dashboard.title}
        json={description}
        tools={<PreviewChoice<ShowcaseState> label="State" value={state()} onChange={setState} options={showcaseStates} />}
      >
        <div class="ui-charts-dashboard__bar">
          <div class="ui-charts-dashboard__heading">
            <p>{dashboard.eyebrow}</p>
            <h2>{dashboard.title}</h2>
            <span>{dashboard.asOf}</span>
          </div>
        </div>
        <DashboardGrid>
          <DashboardSection ariaLabel="Key figures" headingLevel={3}>
            <ShowcaseFrame spec={dashboard.stats} title="Key figures" state={state()} height={0} onRetry={() => setState("data")} />
          </DashboardSection>
          <For each={dashboard.sections}>
            {(section) => (
              <DashboardSection title={section.title} icon={section.icon} headingLevel={3}>
                <For each={section.panels}>
                  {(panel) => (
                    <ShowcaseFrame
                      spec={panel.spec}
                      title={panel.id}
                      state={state()}
                      width={panel.width}
                      height={panelHeight(panel.id, panel.height, panel.compactHeight)}
                      empty={panel.empty}
                      intended={panel.intended}
                      onRetry={() => setState("data")}
                      headingLevel={4}
                    />
                  )}
                </For>
              </DashboardSection>
            )}
          </For>
        </DashboardGrid>
      </Preview>
      <p class="ui-charts-hint">The JSON description includes a sample of each data series.</p>
    </div>
  );
}
