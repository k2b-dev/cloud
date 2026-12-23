import { createSmallViewer } from "@k2b/cloud/browser/files";
import { type FileSource, getFileViewPreviewKind, lightboxRenderers } from "@k2b/ui";
import { Lightbox, type LightboxItem } from "@k2b/ui/v2";
import { createContext, createMemo, type JSX, onCleanup, Show, useContext } from "solid-js";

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

/** A tab or an unfolded row hosts the preview action beside its own title. */
export const PreviewHead = createContext<(action: JSX.Element) => void>();

/** Read-only workspace tabs and unfolded results can use a file source or an item with context actions. */
export function AssistantFilePreview(
  props: { item: LightboxItem } | { path: string; name?: string; source: Pick<FileSource, "read" | "downloadHref"> },
) {
  const item = createMemo((): LightboxItem => {
    if ("item" in props) return props.item;
    const { path, source } = props;
    const href = source.downloadHref?.(path) ?? undefined;
    const file = { path };
    return {
      name: props.name ?? path.split("/").pop() ?? path,
      file,
      // the server hands out the file only as a download; a PDF opens in a tab from the viewer's own copy
      newTab: getFileViewPreviewKind(file) === "pdf" ? undefined : false,
      src: href,
      load: () => source.read(path),
      downloadUrl: href,
    };
  });
  const viewer = createSmallViewer(item);
  const head = useContext(PreviewHead);
  if (head) {
    head(<viewer.Expand />);
    onCleanup(() => head(undefined));
  }
  return <viewer.Preview />;
}
