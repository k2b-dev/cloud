import { Icon, tipText } from "@k2b/ui/v2";
import { Match, Show, Switch } from "solid-js";
import { useMessages, wordsOf } from "./messages";
import type { EditorModel } from "./model";

/**
 * What Ctrl+S does now stands beside the name, because the person may be in every area. Where the area "Export" says it on its
 * button, it does not stand here as well. An export that goes on after the person left that area is told here too.
 */
export const SaveState = (props: { model: EditorModel }) => {
  const t = useMessages();
  const way = () => {
    const { canSave, saving, exporting, area } = props.model;
    if (canSave()) return exporting.running() && !saving.running() && area() !== "export" ? exporting : saving;
    return area() === "export" ? undefined : exporting;
  };
  return (
    <Show when={way()}>
      {(way) => {
        const words = () => wordsOf(t(), way().isSave());
        const arrived = () => (way().started() ? t().started : words().done);
        return (
          <Switch>
            <Match when={way().running()}>
              <span class="luma-state" data-turning="" data-k2-tip={tipText(words().running)}>
                <Icon name="loader-2" />
                <span class="luma-state-words" data-word="saving">
                  {words().running}
                </span>
              </span>
            </Match>
            <Match when={way().done()}>
              <span class="luma-state" data-started={way().started() ? "" : undefined} data-k2-tip={tipText(arrived())}>
                <Icon name={way().started() ? "download" : "check"} />
                <span class="luma-state-words" data-word="saved">
                  {arrived()}
                </span>
              </span>
            </Match>
          </Switch>
        );
      }}
    </Show>
  );
};

/** Always there while a mark is hidden, so that a person knows it before the file is made. "Export" says it beside its button. */
export const HiddenNote = (props: { model: EditorModel }) => {
  const t = useMessages();
  return (
    <Show when={(props.model.canSave() || props.model.area() !== "export") && props.model.lacksMarks()}>
      <span class="luma-state" data-k2-tip={tipText(t().notInFile)}>
        <Icon name="eye-off" />
        <span class="luma-state-words" data-word="hidden">
          {t().withoutHidden}
        </span>
      </span>
    </Show>
  );
};
