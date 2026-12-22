import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { Preview } from "../showcase/Preview";

/** The prototype owns its navigation. Mirror its current scene in the two shareable links. */
export default function PwaPreview(props: { title: string; src: string; workflows?: { key: string; label: string; href: string }[] }) {
  const [scene, setScene] = createSignal(props.src.split("#")[1]);
  let frame: HTMLIFrameElement | undefined;
  onMount(() => {
    if (!frame) return;
    // The island replaces its server markup. Start the interactive document once, after that replacement.
    frame.src = props.src;
    const reflect = () => {
      const current = frame?.dataset.scene;
      if (!current) return;
      const value = current === "cafe" ? "bon" : current;
      setScene(value);
      const url = new URL(location.href);
      const key = props.workflows ? "flow" : "component";
      if (value === "list" || value === "retouren") url.searchParams.delete(key);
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
          <nav class="ui-pwa-flows" aria-label="iPad workflows" lang="de">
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
      <Preview title={props.title} initialDevice="tablet" open={`${props.src.split("#")[0]}#${scene()}`}>
        <iframe ref={frame} title={props.title} lang="de" />
      </Preview>
    </div>
  );
}
