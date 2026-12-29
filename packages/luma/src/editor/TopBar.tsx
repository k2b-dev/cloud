import { Button, Popover, tipText, VisuallyHidden } from "@k2b/ui/v2";
import { createSignal, Show } from "solid-js";
import { useMessages } from "./messages";
import type { EditorModel } from "./model";
import type { Pictures } from "./pictures";
import { SaveButton } from "./SaveButton";
import { HiddenNote, SaveState } from "./SaveState";
import { Strip } from "./Strip";
import type { StripRoom } from "./stripRoom";
import { formatName } from "./values";

/** The name of the picture and its place among the others. Where the strip has no room, it opens the strip in a panel. */
const PictureName = (props: { pictures: Pictures; room: StripRoom; onAdd?: () => void }) => {
  const t = useMessages();
  const { pictures, room } = props;
  const [isShown, show] = createSignal(false);
  const position = () => ({ place: pictures.placeOf(pictures.shown().key) + 1, total: pictures.keys().length });
  const name = () => {
    const { key } = pictures.shown();
    return key === undefined ? "" : pictures.nameOf(key);
  };
  const words = () => (
    <>
      <span class="luma-name">{name()}</span>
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

/**
 * The way out, what is open, and the way to save if the caller has one. It stays while the photo changes: a person may look through all pictures
 * in its panel when the one that they chose arrives.
 */
export const TopBar = (props: {
  model: EditorModel;
  pictures: Pictures;
  room: StripRoom;
  name?: string;
  several: boolean;
  onAdd?: () => void;
  close?: () => void;
}) => {
  const t = useMessages();
  /** What a save makes: the whole photo in its format. Without a way to save, it is the file of "Export". */
  const file = () => {
    const { canSave, output } = props.model;
    return canSave() ? { ...output.full(), format: output.own } : { ...output.result(), format: output.format() };
  };
  const State = () => (
    <>
      <Show when={props.model.session.unsaved()}>
        <span class="luma-dot" data-k2-tip={tipText(t().unsaved)}>
          <VisuallyHidden>{t().unsaved}</VisuallyHidden>
        </span>
      </Show>
      <SaveState model={props.model} />
    </>
  );
  /** While the photo loads, its size is known only if the caller gave it. */
  const isSizeKnown = () => props.model.standIn?.hasSize ?? true;
  const isFormatKnown = () => props.model.standIn?.isKept ?? true;
  return (
    <div class="luma-top" data-saves={props.model.canSave() ? "" : undefined}>
      <Show when={props.close}>
        {(close) => (
          <div class="k2b-overlay-surface luma-close">
            <Button icon="x" variant="ghost" label={t().close} onClick={() => close()()} />
          </div>
        )}
      </Show>
      <div
        class="k2b-overlay-surface luma-facts"
        data-saving={props.model.main().running() ? "" : undefined}
        data-panel={props.several && !props.room.beside() ? "" : undefined}
      >
        {/* Beside "Save", which shows most of it, a sign is enough. All of them have one place, so nothing moves. */}
        <Show when={props.model.canSave()} fallback={<State />}>
          <span class="luma-sign">
            <State />
          </span>
        </Show>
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
          <PictureName pictures={props.pictures} room={props.room} onAdd={props.onAdd} />
        </Show>
        <Show when={isSizeKnown()}>
          <span class="luma-size">
            {`${file().width} × ${file().height}`}
            <span class="luma-unit"> px</span>
          </span>
        </Show>
        <Show when={!props.model.view.narrow() && isFormatKnown()}>
          <span class="luma-size luma-format">{formatName(file().format)}</span>
        </Show>
        <HiddenNote model={props.model} />
      </div>
      <Show when={props.model.canSave()}>
        <div class="k2b-overlay-surface luma-store">
          <SaveButton model={props.model} />
        </div>
      </Show>
    </div>
  );
};
