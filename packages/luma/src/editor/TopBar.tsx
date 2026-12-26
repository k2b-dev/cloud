import { Button, Popover, tipText, VisuallyHidden } from "@k2b/ui/v2";
import { createSignal, Show } from "solid-js";
import { useMessages } from "./messages";
import { useModel } from "./model";
import { HiddenNote, SaveState } from "./SaveState";
import { Strip } from "./Strip";
import { formatName } from "./values";

/** The name of the picture and its place among the others. Where the strip has no room, it opens the strip in a panel. */
const PictureName = (props: { onAdd?: () => void }) => {
  const t = useMessages();
  const { pictures, room } = useModel();
  const [isShown, show] = createSignal(false);
  const position = () => {
    const [all, { source }] = [pictures.sources(), pictures.shown()];
    return { place: source ? all.indexOf(source) + 1 : 0, total: all.length };
  };
  const words = () => (
    <>
      <span class="luma-name">{pictures.nameOf(pictures.sources()[position().place - 1]!)}</span>
      <span class="luma-position">
        <span aria-hidden="true">
          {position().place}/{position().total}
        </span>
        <VisuallyHidden>{t().position(position())}</VisuallyHidden>
      </span>
    </>
  );
  return (
    <Show when={!room.beside()} fallback={words()}>
      <Popover
        variant="ghost"
        title={t().pictures}
        open={isShown()}
        onOpenChange={show}
        content={<Strip rows pictures={pictures} onAdd={props.onAdd} onChosen={() => show(false)} />}
      >
        <span class="luma-names">{words()}</span>
      </Popover>
    </Show>
  );
};

/** The way out, what is open, and what the save does. */
export const TopBar = (props: { name?: string; several: boolean; onAdd?: () => void }) => {
  const t = useMessages();
  const { close, session, output, saving, view, room } = useModel();
  const size = () => `${output.result().width} × ${output.result().height}`;
  return (
    <div class="luma-top">
      <Show when={close}>
        {(close) => (
          <div class="k2b-overlay-surface luma-close">
            <Button icon="x" variant="ghost" label={t().close} onClick={() => close()()} />
          </div>
        )}
      </Show>
      <div
        class="k2b-overlay-surface luma-facts"
        data-saving={saving.running() ? "" : undefined}
        data-panel={props.several && !room.beside() ? "" : undefined}
      >
        <Show when={session.unsaved()}>
          <span class="luma-dot" data-k2-tip={tipText(t().unsaved)}>
            <VisuallyHidden>{t().unsaved}</VisuallyHidden>
          </span>
        </Show>
        <SaveState />
        <Show
          when={props.several}
          fallback={
            <Show when={props.name}>
              <span class="luma-name" title={props.name}>
                {props.name}
              </span>
            </Show>
          }
        >
          <PictureName onAdd={props.onAdd} />
        </Show>
        <span class="luma-size">
          {size()}
          <span class="luma-unit"> px</span>
        </span>
        <Show when={!view.narrow()}>
          <span class="luma-size luma-format">{formatName(output.format())}</span>
        </Show>
        <HiddenNote />
      </div>
    </div>
  );
};
