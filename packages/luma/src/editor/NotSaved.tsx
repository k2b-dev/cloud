import { Notice } from "@k2b/ui/v2";
import { batch, Show } from "solid-js";
import { useMessages, wordsOf } from "./messages";
import type { PhotoKey } from "./photos";
import type { Pictures } from "./pictures";

/** Pictures of which a save, or an export beside it, failed. */
const Missed = (props: { pictures: Pictures; keys: readonly PhotoKey[]; isSave: boolean }) => {
  const t = useMessages();
  const { nameOf, choose, edits } = props.pictures;
  const way = (key: PhotoKey) => (props.isSave ? edits(key)?.main() : edits(key)?.exporting);
  return (
    <Show when={props.keys[0]}>
      {(first) => (
        <Notice
          tone="bad"
          title={wordsOf(t(), props.isSave).failedOther({ count: props.keys.length, name: nameOf(first()) })}
          actions={[
            { label: t().openPicture, onClick: () => choose(first()) },
            { label: t().dismiss, onClick: () => batch(() => props.keys.forEach((key) => way(key)?.dismiss())) },
          ]}
        >
          <Show when={props.keys.some((key) => edits(key)?.session.unsaved())}>{t().editsKept}</Show>
        </Notice>
      )}
    </Show>
  );
};

/**
 * The pictures beside the open one that could not be saved or exported, or that lack a chosen font, with the way to the first. There stands why, and another try. The
 * message goes along to every other picture, so a person can put it away.
 */
export const NotSaved = (props: { pictures: Pictures }) => {
  const t = useMessages();
  const { missed, withoutFont, nameOf, choose, edits } = props.pictures;
  return (
    <>
      <Missed pictures={props.pictures} keys={missed.save()} isSave />
      <Missed pictures={props.pictures} keys={missed.export()} isSave={false} />
      <Show when={withoutFont()[0]}>
        {(first) => (
          <Notice
            tone="bad"
            title={t().fontNotLoadedOther({ name: nameOf(first()) })}
            actions={[
              { label: t().openPicture, onClick: () => choose(first()) },
              { label: t().dismiss, onClick: () => edits(first())?.fonts.dismiss() },
            ]}
          >
            <Show when={edits(first())?.fonts.canGiveUp()}>{t().fontKept}</Show>
          </Notice>
        )}
      </Show>
    </>
  );
};
