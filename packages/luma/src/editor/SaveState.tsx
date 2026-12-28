import { Icon, tipText } from "@k2b/ui/v2";
import { Match, Show, Switch } from "solid-js";
import { useMessages } from "./messages";
import type { EditorModel } from "./model";

/**
 * Ctrl+S saves from every area, and the person stays there. These two parts then say beside the name what the area "Export"
 * says around its button: what the save does now, and that the file lacks a mark. What failed stands over the photo.
 */
export const SaveState = (props: { model: EditorModel }) => {
  const t = useMessages();
  const saving = () => props.model.saving;
  return (
    <Show when={props.model.area() !== "export"}>
      <Switch>
        <Match when={saving().running()}>
          <span class="luma-state" data-turning="">
            <Icon name="loader-2" />
            <span class="luma-state-words" data-word="saving">
              {t().saving}
            </span>
          </span>
        </Match>
        <Match when={saving().done()}>
          <span class="luma-state" data-started={saving().started() ? "" : undefined}>
            <Icon name={saving().started() ? "download" : "check"} />
            <span class="luma-state-words" data-word="saved">
              {saving().started() ? t().started : t().saved}
            </span>
          </span>
        </Match>
      </Switch>
    </Show>
  );
};

/** Always there while a mark is hidden, so that a person knows it before the file is made. */
export const HiddenNote = (props: { model: EditorModel }) => {
  const t = useMessages();
  return (
    <Show when={props.model.area() !== "export" && props.model.lacksMarks()}>
      <span class="luma-state" data-k2-tip={tipText(t().notInFile)}>
        <Icon name="eye-off" />
        <span class="luma-state-words" data-word="hidden">
          {t().withoutHidden}
        </span>
      </span>
    </Show>
  );
};
