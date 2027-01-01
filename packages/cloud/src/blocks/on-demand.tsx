import { createEffect, createSignal, type JSX, onCleanup, onMount, Show, untrack } from "solid-js";
import { isServer } from "solid-js/web";
import { chartHandoff } from "../ai/chat/chart-handoff";
import { importOnDemand } from "../browser/reload";
import type { takeOverDrawing } from "./view-handover";

/**
 * The server's drawing of a part whose code the browser loads on demand. `name` finds it again, see `drawingKey`.
 * `script` belongs to a view that takes its drawing over (`drawingScript` of `view-handover.ts`): the drawing remembers
 * what a person sets from the first picture on.
 */
export const ServerDrawing = (props: { name: string; script?: string; children: JSX.Element }) => (
  <cloud-chart-drawing
    class="contents"
    data-cloud-chart-server={isServer ? "" : undefined}
    data-cloud-chart-key={props.name}
    data-cloud-view={props.script ? "" : undefined}
  >
    <Show when={isServer && props.script}>{(script) => <script innerHTML={script()} />}</Show>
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
 *
 * With `takeOver` (`takeOverDrawing` of `view-handover.ts`) the part is a whole view, such as a page of an application, that
 * stands on the page once. Its drawing stays as it is and usable: what the person types and sets in it goes to the view when
 * the code arrives, and a press after a failed load tries again. What registers with its surroundings, such as a `Pane`,
 * stays outside.
 */
export function onDemandView<Module>(load: () => Promise<Module>, takeOver?: typeof takeOverDrawing) {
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
  /** Says that a part whose failure raised the notice is there now. */
  let arrived: (() => void) | undefined;
  /** Loads the code ahead of its use. Nobody waits for it yet, so a failure stays silent: the part loads it again. */
  const preload = async (): Promise<void> => {
    if (module()) return;
    const loaded = await start().catch(() => undefined);
    if (!loaded) return;
    arrived?.();
    setModule(() => loaded);
  };
  /** Loads the code for a part on the page, which says when that fails. */
  const need = async () => {
    if (module()) return;
    const loaded = await importOnDemand(start, (next) => {
      // A part that fails again counts once: the notice now stands for its newest failure.
      arrived?.();
      arrived = next;
    });
    if (loaded) arrived?.();
    setModule(() => loaded ?? null);
  };

  type ViewProps = {
    name: string;
    /** Keeps the place without a drawing. `retry` loads the code again after a failure. */
    pending: (failed: () => boolean, retry: () => void) => JSX.Element;
    children: (module: Module) => JSX.Element;
  };
  const retry = () => void need();

  function WholeView(props: ViewProps) {
    onMount(retry);
    const drawing = untrack(module) ? undefined : chartHandoff()(props.name);
    const [shown, setShown] = createSignal(untrack(module));
    if (drawing && takeOver) {
      const { swap } = takeOver(drawing, retry);
      let disposed = false;
      onCleanup(() => {
        disposed = true;
      });
      createEffect(() => {
        const loaded = module();
        if (loaded) swap(() => !disposed && setShown(() => loaded));
      });
    }
    return (
      <Show when={drawing ? shown() : module()} fallback={drawing ?? props.pending(() => module() === null, retry)}>
        {(loaded) => props.children(loaded())}
      </Show>
    );
  }

  function View(props: ViewProps) {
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
      <Show when={module()} fallback={drawing ?? props.pending(() => module() === null, retry)}>
        {(loaded) => <Loaded module={loaded()} />}
      </Show>
    );
  }
  return { View: takeOver ? WholeView : View, preload, failed: () => module() === null };
}
