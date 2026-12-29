import { Button, VisuallyHidden } from "@k2b/ui/v2";
import { type JSX, Show } from "solid-js";
import { useMessages, wordsOf } from "./messages";
import { type EditorModel, useModel } from "./model";
import type { Handover } from "./saving";

/** The turning sign covers the word, which only holds the width. A longer one would push what stands beside it away. */
const Word = (props: { way: Handover; children: JSX.Element }) => {
  const t = useMessages();
  return (
    <Show when={props.way.running()} fallback={props.children}>
      <span aria-hidden="true">{props.children}</span>
      <VisuallyHidden>{wordsOf(t(), props.way.isSave()).running}</VisuallyHidden>
    </Show>
  );
};

/**
 * Hands the photo to the caller, from every area. Without a change since the last save it is off, but it keeps the focus and
 * says why: a person with a keyboard stays where they pressed it.
 */
export const SaveButton = (props: { model: EditorModel }) => {
  const t = useMessages();
  const saving = () => props.model.saving;
  /** While the photo loads, no tool reaches it, and neither does a save. */
  const isLoading = () => props.model.standIn !== undefined;
  return (
    <Button
      variant="primary"
      icon="device-floppy"
      busy={saving().running()}
      disabled={isLoading() || !props.model.session.unsaved()}
      reason={isLoading() ? t().opening : t().nothingToSave}
      onClick={() => void saving().run()}
    >
      <Word way={saving()}>{t().save}</Word>
    </Button>
  );
};

/** Gives the person a file with the settings beside it, and says what became of it. */
export const ExportButton = () => {
  const t = useMessages();
  const { exporting } = useModel();
  const word = () => {
    if (exporting.running() || !exporting.done()) return t().exportFile;
    return exporting.started() ? t().started : wordsOf(t(), exporting.isSave()).done;
  };
  return (
    <div class="luma-out">
      <Button
        variant="primary"
        icon={exporting.done() && !exporting.started() ? "check" : "download"}
        busy={exporting.running()}
        onClick={() => void exporting.run()}
      >
        <Word way={exporting}>{word()}</Word>
      </Button>
    </div>
  );
};
