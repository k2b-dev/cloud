import { Chart } from "@k2b/ui";
import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { Preview, PreviewChoice } from "./Preview";
import {
  chartExplain,
  readings,
  type TrafficOptions,
  type TrafficState,
  today,
  trafficCode,
  trafficDefaults,
  trafficFromSearch,
  trafficSearch,
  trafficStates,
  yesterday,
} from "./traffic";

/**
 * The live example of the Chart page and its code: the state (data, empty, error), three switches, a reset, and the
 * code of exactly what shows, ready to copy. The choice stays in the address, so a reload or a shared link shows the same.
 */
export default function ChartShowcase(props: { initial: TrafficOptions }) {
  const [options, setOptions] = createSignal<TrafficOptions>(props.initial);
  let picker: HTMLDivElement | undefined;

  onMount(() => {
    const restore = () => {
      setOptions(trafficFromSearch(location.search));
    };
    window.addEventListener("popstate", restore);
    onCleanup(() => window.removeEventListener("popstate", restore));
  });

  const update = (next: Partial<TrafficOptions>) => {
    const value = { ...options(), ...next };
    setOptions(value);
    history.replaceState(history.state, "", `${location.pathname}${trafficSearch(value)}${location.hash}`);
  };
  const failed = () => options().state === "Error";
  const series = () =>
    options().state === "Empty"
      ? []
      : [{ label: "Today", data: readings(today) }, ...(options().compare ? [{ label: "Yesterday", data: readings(yesterday) }] : [])];
  const code = () => trafficCode(options());

  const Toggle = (toggle: { name: "compare" | "area" | "points"; label: string }) => (
    <label>
      <input
        type="checkbox"
        checked={options()[toggle.name]}
        disabled={options().state !== "Data"}
        onChange={(event) => update({ [toggle.name]: event.currentTarget.checked })}
      />
      {toggle.label}
    </label>
  );

  return (
    <>
      <Preview
        title="API traffic"
        codeAnchor="code"
        source={code}
        reset={() => update(trafficDefaults)}
        tools={
          <div ref={picker}>
            <PreviewChoice<TrafficState>
              label="State"
              options={trafficStates.map((value) => ({ value, label: value }))}
              value={options().state}
              onChange={(state) => update({ state })}
            />
          </div>
        }
      >
        <div class="ui-show__stage">
          <div class="ui-show__scene">
            <div class="ui-show__graphhead">
              <strong>API traffic</strong>
              <small>Requests per minute</small>
            </div>
            <Show
              when={!failed()}
              fallback={
                <div class="ui-show__failed" role="alert">
                  <b>Couldn’t load traffic data</b>
                  <button
                    type="button"
                    onClick={() => {
                      update({ state: "Data" });
                      picker?.querySelector("button")?.focus();
                    }}
                  >
                    Try again
                  </button>
                </div>
              }
            >
              <div class="k2b-ui ui-show__plot">
                <Chart
                  kind="line"
                  padding={{ left: 68 }}
                  series={series()}
                  xAxis={{ domain: [0, 24], insetEndpointLabels: true, format: (x: number) => `${x}h` }}
                  yAxis={{ domain: [0, 1000], ticks: 5 }}
                  area={options().area}
                  points={options().points}
                  legend
                  labels={{ interactiveLine: "API traffic in requests per minute", empty: "No readings for this day" }}
                  style={{ height: "14rem" }}
                />
              </div>
            </Show>
          </div>
          <div class="ui-show__controls">
            <Toggle name="compare" label="Compare" />
            <Toggle name="area" label="Fill area" />
            <Toggle name="points" label="Points" />
          </div>
        </div>
      </Preview>
      <Show when={!failed()}>
        <p>{chartExplain}</p>
      </Show>
    </>
  );
}
