import { Notice } from "@k2b/ui/v2";
import { Show } from "solid-js";
import { useMessages } from "./messages";
import type { Pictures } from "./pictures";

/** The pictures beside the open one that could not be saved, with the way to the first. There stands why, and another try. */
export const NotSaved = (props: { pictures: Pictures }) => {
  const t = useMessages();
  const { missed, nameOf, choose } = props.pictures;
  return (
    <Show when={missed()[0]}>
      {(first) => (
        <Notice
          tone="bad"
          title={t().notSavedOther({ count: missed().length, name: nameOf(first()) })}
          actions={[{ label: t().openPicture, onClick: () => choose(first()) }]}
        >
          {t().editsKept}
        </Notice>
      )}
    </Show>
  );
};
