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

type Field = HTMLInputElement | HTMLTextAreaElement;
const fieldsOf = (place: Element) => [...place.querySelectorAll<Field>("input, textarea")];

/** Repeats what the person changed in the server's field in the field that takes its place, with the event its control hears. */
const repeatChange = (field: Field, next: Field | undefined) => {
  if (!next) return;
  if (field.type === "checkbox" && "checked" in field && "checked" in next) {
    if (field.checked === field.defaultChecked) return;
    next.checked = field.checked;
    next.dispatchEvent(new Event("change", { bubbles: true }));
  } else if (field.value !== field.defaultValue) {
    next.value = field.value;
    next.dispatchEvent(new Event("input", { bubbles: true }));
  }
};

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
  let loading: Promise<Module> | undefined;
  /** One load at a time; a failed one can be tried again. */
  const start = (): Promise<Module> => {
    loading ??= load().finally(() => {
      loading = undefined;
    });
    return loading;
  };
  /** Loads the code ahead of its use. Nobody waits for it yet, so a failure stays silent: the part loads it again. */
  const preload = async (): Promise<void> => {
    if (module()) return;
    const loaded = await start().catch(() => undefined);
    if (loaded) setModule(() => loaded);
  };
  /** Loads the code for a part on the page, which says when that fails. */
  const need = async () => {
    if (module()) return;
    const loaded = await importOnDemand(start);
    setModule(() => loaded ?? null);
  };

  function View(props: { name: string; pending: (failed: () => boolean) => JSX.Element; children: (module: Module) => JSX.Element }) {
    onMount(() => void need());
    const drawing = module() ? undefined : chartHandoff()(props.name);
    if (drawing) {
      // Its fields stay usable from the keyboard; everything that needs the code waits.
      drawing.style.pointerEvents = "none";
      for (const button of drawing.querySelectorAll("button")) button.disabled = true;
    }
    function Loaded(input: { module: Module }) {
      let root!: HTMLDivElement;
      const before = drawing ? fieldsOf(drawing) : [];
      const focused = before.findIndex((field) => field === document.activeElement);
      onMount(() => {
        const fields = fieldsOf(root);
        before.forEach((field, index) => repeatChange(field, fields[index]));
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
