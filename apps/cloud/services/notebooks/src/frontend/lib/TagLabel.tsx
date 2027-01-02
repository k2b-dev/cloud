import { normalizeTag } from "@k2b/editor/markdown/lib/tags";
import { Show } from "solid-js";
import { tagLook } from "../../lib/tag-label";

/** A tag as it looks everywhere (`lib/tag-label.ts`), with `href` as a link. */
export function TagLabel(props: { tag: string; href?: string }) {
  const words = () => (
    <>
      <i>#</i>
      {normalizeTag(props.tag)}
    </>
  );
  return (
    <Show when={props.href} fallback={<span {...tagLook(props.tag)}>{words()}</span>}>
      {(href) => (
        <a {...tagLook(props.tag)} href={href()}>
          {words()}
        </a>
      )}
    </Show>
  );
}
