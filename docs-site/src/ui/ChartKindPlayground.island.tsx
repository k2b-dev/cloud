import { createSignal, For, Show } from "solid-js";
import { chartShowcaseKind } from "./demo-sections/charts/examples";
import { ShowcaseFrame, type ShowcaseState, showcaseStates } from "./demo-sections/charts/ShowcaseFrame";
import { specToTsx } from "./demo-sections/charts/tsx";
import { Preview, PreviewChoice } from "./showcase/Preview";

/** The chart owns its view switch. The preview selects the example, state and width. */
export default function ChartKindPlayground(props: { kind: string }) {
  const kind = chartShowcaseKind(props.kind)!;
  const [exampleId, setExampleId] = createSignal(kind.examples[0]!.id);
  const [state, setState] = createSignal<ShowcaseState>("data");
  const example = () => kind.examples.find((entry) => entry.id === exampleId()) ?? kind.examples[0]!;
  return (
    <div class="ui-charts-playground k2b-ui">
      <Preview
        title={kind.title}
        source={() => specToTsx(example().spec)}
        json={() => JSON.stringify(example().spec, null, 2)}
        tools={
          <div class="ui-charts-controls" role="group" aria-label="Example controls">
            <Show when={kind.examples.length > 1}>
              <PreviewChoice
                label="Example"
                value={exampleId()}
                onChange={setExampleId}
                options={kind.examples.map((entry) => ({ value: entry.id, label: entry.title }))}
              />
            </Show>
            <PreviewChoice<ShowcaseState> label="State" value={state()} onChange={setState} options={showcaseStates} />
          </div>
        }
      >
        <div class="ui-charts-stage">
          <For each={[example()]}>
            {(current) => (
              <ShowcaseFrame
                spec={current.spec}
                title={current.title}
                subtitle={current.summary}
                state={state()}
                height={current.height ?? 260}
                onRetry={() => setState("data")}
                headingLevel={2}
              />
            )}
          </For>
          <Show when={kind.examples.length > 1 && kind.kind !== "table"}>
            <p class="ui-charts-stage__note">{example().summary}</p>
          </Show>
        </div>
      </Preview>
      <p class="ui-charts-hint">
        Copy the SolidJS props from <strong>Code</strong> or the portable description from <strong>JSON</strong>. The host supplies actions
        such as sorting, filtering and retry.
      </p>
    </div>
  );
}
