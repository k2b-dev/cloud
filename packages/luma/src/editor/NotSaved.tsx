import { Notice } from "@k2b/ui/v2";
import { batch, Show } from "solid-js";
import { useMessages } from "./messages";
import type { Pictures } from "./pictures";

/**
 * The pictures beside the open one that could not be saved, or that lack a chosen font, with the way to the first. There stands why, and another try. The
 * message goes along to every other picture, so a person can put it away.
 */
export const NotSaved = (props: { pictures: Pictures }) => {
  const t = useMessages();
  const { missed, withoutFont, nameOf, choose, edits } = props.pictures;
  return (
    <>
      <Show when={missed()[0]}>
        {(first) => (
          <Notice
            tone="bad"
            title={t().notSavedOther({ count: missed().length, name: nameOf(first()) })}
            actions={[
              { label: t().openPicture, onClick: () => choose(first()) },
              { label: t().dismiss, onClick: () => batch(() => missed().forEach((source) => edits(source)?.saving.dismiss())) },
            ]}
          >
            <Show when={missed().some((source) => edits(source)?.session.unsaved())}>{t().editsKept}</Show>
          </Notice>
        )}
      </Show>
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
