import { createComponent, createSignal, onCleanup, onMount, Show } from "solid-js";
import * as demos from "./form-samples";
import type { Sample } from "./form-source";
import { Preview, PreviewChoice } from "./Preview";

export default function FormPreview(props: { samples: Sample[]; initialVariant: string }) {
  const resolve = (name: string | null) => props.samples.find((s) => s.name === name) ?? props.samples[0];
  const [sample, setSample] = createSignal(resolve(props.initialVariant));
  const select = (name: string) => {
    setSample(resolve(name));
    const url = new URL(location.href);
    if (sample() === props.samples[0]) url.searchParams.delete("variant");
    else url.searchParams.set("variant", sample().name);
    history.replaceState(history.state, "", url);
  };
  onMount(() => {
    const restore = () => setSample(resolve(new URLSearchParams(location.search).get("variant")));
    window.addEventListener("popstate", restore);
    onCleanup(() => window.removeEventListener("popstate", restore));
  });

  return (
    <div class="ui-form-demo">
      <Preview
        title="Example"
        source={() => sample().code}
        reset={() => setSample({ ...sample() })}
        tools={
          <Show when={props.samples.length > 1}>
            <PreviewChoice
              label="Variant"
              value={sample().name}
              options={props.samples.map(({ name, label }) => ({ value: name, label }))}
              onChange={select}
            />
          </Show>
        }
      >
        <div class="ui-form-stage">
          <div class="k2-ui ui-form-live" data-example={sample().name}>
            <Show when={sample()} keyed>
              {(current) => createComponent(demos[current.name], {})}
            </Show>
          </div>
        </div>
      </Preview>
    </div>
  );
}
