import { createMemo, createSignal, onCleanup, onMount, Show } from "solid-js";
import { Preview, PreviewChoice, type PreviewDevice } from "../showcase/Preview";
import { RecipeLocaleProvider, type RecipeName, recipeLocale, resolveRecipeState } from "./recipes";

const widths = { browser: undefined, tablet: 1024, phone: 390 } as const;
type ExampleWidth = 1440 | Exclude<(typeof widths)[PreviewDevice], undefined>;
const initialDevice = (width?: ExampleWidth) => (width === 1024 ? "tablet" : width === 390 ? "phone" : "browser");
const PHONE_BELOW = 1024;

export type ExampleProps = {
  /** The recipe's file name without `.tsx`. */
  recipe: RecipeName;
  /** Link to the figure unless its section already owns the same fragment. */
  anchor?: RecipeName;
  /** What the screen is, for the frame's name and the tab list. */
  title: string;
  /** The recipe's path in the repository, named in the foot. */
  path: string;
  /** The whole recipe file. */
  source: string;
  /** The recipe's states beside its default, as value and label; the first is the default. */
  states: readonly { value: string; label: string }[];
  /** The height of the screen at a desktop width, in px; a phone shows it 15 % higher. */
  height: number;
  /** An optional starting width. Browser otherwise uses the space in the article. */
  width?: ExampleWidth;
};

/** Render the actual recipe in the article. Only a simulated viewport or an automated interaction
 * needs a separate document, so that its media queries, focus and dialogs stay inside the example. */
export default function Example(props: ExampleProps) {
  const [state, setState] = createSignal(props.states[0]?.value ?? "");
  const [width, setWidth] = createSignal<ExampleWidth | undefined>(props.width);
  const [available, setAvailable] = createSignal(0);
  const shown = () => width() ?? available();
  const scale = () => (available() && width() ? Math.min(1, available() / shown()) : 1);
  const inline = createMemo(() => {
    // Failed recipes reload on retry. The payment example starts with an open modal.
    if (width() || state() === "failed" || (props.recipe === "table" && state() === "paying")) return;
    const selected = resolveRecipeState(props.recipe, state());
    return selected && !selected.press.length ? selected : undefined;
  });
  let stage: HTMLDivElement | undefined;
  let frame: HTMLIFrameElement | undefined;

  const src = () => {
    const base = `/en/ui/v2/recipe/${props.recipe}`;
    return state() && state() !== props.states[0]?.value ? `${base}?state=${encodeURIComponent(state())}` : base;
  };
  const phoneHeight = () => Math.round(props.height * 1.15);

  /** The page's theme (Fibel's switch) carried into the same-origin frame. */
  const syncTheme = () => {
    const root = frame?.contentDocument?.documentElement;
    if (!root) return;
    const page = document.documentElement;
    const theme = page.classList.contains("dark") ? "dark" : "light";
    root.classList.remove("dark", "light");
    root.classList.add(theme);
    root.dataset.theme = theme;
    root.style.colorScheme = theme;
  };

  onMount(() => {
    // Let the browser measure all examples together. The hidden stage keeps its last width on the Code tab.
    const resize = new ResizeObserver(([entry]) => {
      if (entry?.contentRect.width) setAvailable(Math.round(entry.contentRect.width));
    });
    if (stage) resize.observe(stage);
    // Links and forms belong to a fictional app. Keep mouse and keyboard activation inside the guide.
    const preventNavigation = (event: Event) => {
      if (event.type === "submit" || (event.target instanceof Element && event.target.closest("a[href]"))) event.preventDefault();
    };
    stage?.addEventListener("click", preventNavigation);
    stage?.addEventListener("submit", preventNavigation);
    const theme = new MutationObserver(syncTheme);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme"] });
    onCleanup(() => {
      stage?.removeEventListener("click", preventNavigation);
      stage?.removeEventListener("submit", preventNavigation);
      resize.disconnect();
      theme.disconnect();
    });
  });

  const lines = () => props.source.split("\n").length;
  return (
    <figure
      id={props.anchor}
      class="k2b-ui ui-example"
      data-measured={available() ? "" : undefined}
      data-width={width() ?? "auto"}
      data-phone={width() && shown() < PHONE_BELOW ? "" : undefined}
      style={{ "--h": String(props.height), "--phone-h": String(phoneHeight()), ...(width() ? { "--w": String(width()) } : {}) }}
    >
      <Preview
        title={props.title}
        source={() => props.source}
        initialDevice={initialDevice(props.width)}
        onViewport={(device) => setWidth(widths[device] ?? (props.width === 1440 ? props.width : undefined))}
        open={src()}
        tools={
          <Show when={props.states.length > 1}>
            <PreviewChoice label="State" options={props.states} value={state()} onChange={setState} />
          </Show>
        }
      >
        <div ref={stage} class="ui-example__stage">
          <Show
            keyed
            when={inline()}
            fallback={
              <iframe
                ref={frame}
                src={src()}
                title={`${props.title}, live`}
                loading="lazy"
                onLoad={syncTheme}
                style={{ transform: scale() < 1 ? `scale(${scale()})` : undefined }}
              />
            }
          >
            {(selected) => (
              <div class="k2-ui ui-example__live" lang={recipeLocale(props.recipe)}>
                <RecipeLocaleProvider locale={recipeLocale(props.recipe)}>{selected.render()}</RecipeLocaleProvider>
              </div>
            )}
          </Show>
        </div>
      </Preview>
      <figcaption class="ui-example__foot">
        <i class="ti ti-file-code" aria-hidden="true" />
        <code>{props.path}</code>
        <span>· {lines()} lines</span>
        {/* the width and scale of the screen, beside the path: never over the screen's own content */}
        <span class="ui-example__scale">{shown() > 0 && `· ${shown()} px${scale() < 1 ? ` at ${Math.round(scale() * 100)} %` : ""}`}</span>
        <span class="ui-example__fill" />
        <span>
          the same file is a recipe of the skill <code>k2b-ui</code>
        </span>
      </figcaption>
    </figure>
  );
}
