import { isolateHistory } from "@codemirror/commands";
import type { EditorView } from "@codemirror/view";
import { useLocale } from "@k2b/ui";
import { Canvas, Popover, useToast } from "@k2b/ui/v2";
import { createEffect, createSignal, onCleanup, Show } from "solid-js";
import { placeholderSource } from "../../../../lib/placeholders";
import { PLACEHOLDER_LABEL, placeholderOfLabel, placeOfLabel } from "./labels";
import { PlaceholderList } from "./PlaceholderList.port";
import { placeholderMessages } from "./words";

/** What a press on a label opens: the list that changes the placeholder or takes it away. */
export function PlaceholderPanel(props: { view: () => EditorView | undefined; author: string }) {
  const locale = useLocale();
  const t = () => placeholderMessages.resolve([locale()]).t;
  const toast = useToast();
  const [label, setLabel] = createSignal<HTMLElement>();
  const [open, setOpen] = createSignal(false);

  createEffect(() => {
    const dom = props.view()?.dom;
    if (!dom) return;
    const onClick = (event: MouseEvent) => {
      const pressed = event.target instanceof Element ? event.target.closest<HTMLElement>(PLACEHOLDER_LABEL) : null;
      // Known before the press reaches the label, so the label's own panel answers this very press.
      if (pressed && !props.view()?.state.readOnly && pressed !== label()) setLabel(pressed);
    };
    dom.addEventListener("click", onClick, true);
    onCleanup(() => dom.removeEventListener("click", onClick, true));
  });

  /** One step to undo. The caret goes behind the label, or stays in the table whose cell holds it. */
  const replace = (insert: string) => {
    const view = props.view();
    const pressed = label();
    const place = view && pressed && placeOfLabel(pressed, view);
    setOpen(false);
    if (!view || view.state.readOnly || !place) return void toast(t().gone, { status: "bad" });
    view.dispatch({
      changes: { ...place, insert },
      selection: { anchor: place.from + insert.length },
      annotations: isolateHistory.of("full"),
      userEvent: insert ? "input.complete" : "delete",
    });
    // The panel gives the focus back to the label, which is another element now.
    queueMicrotask(() => view.focus());
  };

  return (
    <Show when={label()} keyed>
      {(pressed) => (
        <Popover
          trigger={pressed}
          label={t().changePlaceholder}
          width={300}
          open={open()}
          onOpenChange={setOpen}
          content={
            <Canvas label={t().changePlaceholder}>
              <PlaceholderList
                author={props.author}
                current={placeholderOfLabel(pressed)}
                onPick={(placeholder) => replace(placeholderSource(placeholder))}
                onRemove={() => replace("")}
              />
            </Canvas>
          }
        />
      )}
    </Show>
  );
}
