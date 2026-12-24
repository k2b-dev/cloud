import { LocaleProvider } from "@k2b/ui";
import { Pane, Workspace } from "@k2b/ui/v2";
import { type JSX, Match, Switch } from "solid-js";
import { showcases } from "./components";
import type { Chosen } from "./values";

/** The language of the examples: their dates and amounts read the same on every page. */
export const sampleLocale = "en-GB";

/**
 * An example with what stands around it. The code shows only the example itself. The example reads each value where it
 * needs it, so a changed option changes the running example; only a value its state starts from starts it again.
 */
export function Live(props: { slug: string; values: Chosen; onRetry?: () => void }) {
  const item = showcases[props.slug]!;
  // No icon and no words are nothing at all, as in the code; a component then draws its icon-only form.
  const values = new Proxy({} as Record<string, unknown>, {
    get: (_, name) => props.values[String(name)] || (name === "icon" || name === "text" ? undefined : props.values[String(name)]),
  });
  const example = (): JSX.Element => item.example(values as never, () => props.onRetry?.());
  const place = item.place ?? "center";
  return (
    <LocaleProvider locale={sampleLocale}>
      <Switch>
        <Match when={place === "pane"}>
          <Workspace>
            <Pane>{example()}</Pane>
          </Workspace>
        </Match>
        <Match when={place === "screen"}>{example()}</Match>
        <Match when={place !== "pane" && place !== "screen"}>
          <div
            class="ui-live"
            classList={{ "k2b-ui": item.classic }}
            data-place={place}
            data-opens={item.opens ? "" : undefined}
            data-screen={item.screen ? "" : undefined}
          >
            {example()}
          </div>
        </Match>
      </Switch>
    </LocaleProvider>
  );
}
