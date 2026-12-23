import { createSignal, type JSX, onMount, Show } from "solid-js";
import { isServer } from "solid-js/web";
import { chartHandoff } from "../ai/chat/chart-handoff";
import { importOnDemand } from "../browser/reload";

/** The server's drawing of a part whose code the browser loads on demand. `name` finds it again, see `drawingKey`. */
export const ServerDrawing = (props: { name: string; children: JSX.Element }) => (
  <cloud-chart-drawing class="contents" data-cloud-chart-server={isServer ? "" : undefined} data-cloud-chart-key={props.name}>
    {props.children}
  </cloud-chart-drawing>
);

const fieldsOf = (place: Element) => [...place.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea")];

/**
 * A part of a page whose code the browser loads when the part first appears, so a page without it never carries it.
 * The server draws it at once (`ServerDrawing`). An island removes that drawing as it mounts; `View` puts it back until
 * the code is there, so nothing moves. Without a drawing, `pending` keeps the place; it also says that code failed to
 * load, beside the reload that `importOnDemand` offers.
 */
export function onDemandView<Module>(load: () => Promise<Module>) {
  // Register before an island removes its server children. Each document owns its registry.
  chartHandoff();
  const [module, setModule] = createSignal<Module | null>();
  let loading: Promise<void> | undefined;
  /** Loads the code once; a failed load can be tried again. */
  const preload = (): Promise<void> => {
    if (module()) return Promise.resolve();
    loading ??= importOnDemand(load).then((loaded) => {
      loading = undefined;
      setModule(() => loaded ?? null);
    });
    return loading;
  };

  function View(props: { name: string; pending: (failed: () => boolean) => JSX.Element; children: (module: Module) => JSX.Element }) {
    onMount(() => void preload());
    const drawing = module() ? undefined : chartHandoff()(props.name);
    if (drawing) {
      // Its text fields stay usable; everything that needs the code waits.
      drawing.style.pointerEvents = "none";
      for (const button of drawing.querySelectorAll("button")) button.disabled = true;
    }
    function Loaded(input: { module: Module }) {
      let root!: HTMLDivElement;
      const before = drawing ? fieldsOf(drawing) : [];
      const focused = before.findIndex((field) => field === document.activeElement);
      onMount(() => {
        const fields = fieldsOf(root);
        before.forEach((field, index) => {
          const next = fields[index];
          if (!next || field.value === field.defaultValue) return;
          next.value = field.value;
          next.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertReplacementText" }));
        });
        fields[focused]?.focus({ preventScroll: true });
      });
      return (
        <div class="contents" ref={root}>
          {props.children(input.module)}
        </div>
      );
    }
    return (
      <Show when={module()} fallback={drawing ?? props.pending(() => module() === null)}>
        {(loaded) => <Loaded module={loaded()} />}
      </Show>
    );
  }
  return { View, preload, failed: () => module() === null };
}
