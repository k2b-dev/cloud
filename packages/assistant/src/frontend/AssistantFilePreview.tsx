import { type FileSource, lightboxRenderers } from "@k2b/ui";
import { Lightbox, type LightboxItem } from "@k2b/ui/v2";
import { createMemo, Show } from "solid-js";

export type AssistantGallery = { items: LightboxItem[]; index: number };

/** The chat, its sidebar and the project share the same selection and close behaviour. */
export function AssistantFileGallery(props: {
  selection: AssistantGallery | null;
  onChange: (selection: AssistantGallery | null) => void;
}) {
  return (
    <Show when={props.selection}>
      {(selection) => (
        <Lightbox
          renderers={lightboxRenderers}
          items={selection().items}
          index={selection().index}
          onIndexChange={(index) => props.onChange({ ...selection(), index })}
          onClose={() => props.onChange(null)}
        />
      )}
    </Show>
  );
}

/** Read-only workspace tabs and unfolded results can use a file source or an item with context actions. */
export function AssistantFilePreview(
  props: { item: LightboxItem } | { path: string; name?: string; source: Pick<FileSource, "read" | "downloadHref"> },
) {
  const item = createMemo(() => {
    if ("item" in props) return props.item;
    const { path, source } = props;
    const href = source.downloadHref?.(path) ?? undefined;
    return {
      name: props.name ?? path.split("/").pop() ?? path,
      file: { path },
      src: href,
      load: () => source.read(path),
      downloadUrl: href,
    };
  });
  return <Lightbox embedded renderers={lightboxRenderers} items={[item()]} />;
}
