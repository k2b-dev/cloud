import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { Preview } from "../showcase/Preview";

/** The sample owns navigation. The links and Code tab reflect the scene without reloading the iframe. */
export default function PwaPreview(props: {
  title: string;
  src: string;
  switchHref: string;
  workflows?: { key: string; label: string; href: string }[];
  examples: Record<string, string>;
  sources: Record<string, string>;
}) {
  const [scene, setScene] = createSignal(props.src.split("#")[1]);
  const source = () => {
    const key = scene().replace(/^detail-(person|row)-\d+$/, "detail-$1");
    return props.sources[props.examples[key]];
  };
  let frame: HTMLIFrameElement | undefined;
  onMount(() => {
    if (!frame) return;
    // The island replaces its server markup. Start the interactive document once, after that replacement.
    frame.src = props.src;
    const reflect = () => {
      const current = frame?.dataset.scene;
      if (!current) return;
      const value = current === "cafe" ? "order" : current;
      setScene(value);
      const url = new URL(location.href);
      const key = props.workflows ? "flow" : "component";
      if (value === "list" || value === "returns") url.searchParams.delete(key);
      else url.searchParams.set(key, value);
      if (url.href !== location.href) history.replaceState(history.state, "", url);
    };
    const observer = new MutationObserver(reflect);
    observer.observe(frame, { attributes: true, attributeFilter: ["data-scene"] });
    reflect();
    onCleanup(() => observer.disconnect());
  });

  return (
    <div class="ui-pwa">
      <Show when={props.workflows}>
        {(flows) => (
          <nav class="ui-pwa-flows" aria-label="iPad workflows">
            <For each={flows()}>
              {(flow) => (
                <a href={flow.href} data-flow={flow.key} aria-current={scene() === flow.key ? "page" : undefined}>
                  {flow.label}
                </a>
              )}
            </For>
          </nav>
        )}
      </Show>
      <Preview title={props.title} initialDevice="tablet" open={`${props.src.split("#")[0]}#${scene()}`} source={source}>
        <iframe ref={frame} title={props.title} data-pwa-switch={props.switchHref} />
      </Preview>
    </div>
  );
}
