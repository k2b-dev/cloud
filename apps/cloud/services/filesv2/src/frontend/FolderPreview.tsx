import { lightboxRenderers, useLocale } from "@k2b/ui";
import { Lightbox } from "@k2b/ui/v2";
import { createMemo } from "solid-js";
import type { FileEntry } from "../contracts";
import { useBrowserMessages } from "./browser-messages";
import { type FileLightboxActions, fileLightboxItem } from "./file-lightbox";

function useFileItem() {
  const b = useBrowserMessages();
  const locale = useLocale();
  return (baseId: string, entry: FileEntry, actions: FileLightboxActions) =>
    fileLightboxItem(
      baseId,
      entry,
      actions,
      {
        open: b().open,
        openReadOnly: b().openReadOnly,
        openInTab: b().openInTab,
        copyText: b().copyText,
        copied: b().copiedText,
        share: b().shareSelection,
        failed: b().previewFailed,
      },
      locale(),
    );
}

/** A folder's files large, one after the other. Its items hold steady while the browser follows the current file. */
export default function FolderPreview(props: {
  baseId: string;
  files: readonly FileEntry[];
  index: number;
  /** Where the small view of a document stood when it was opened large. */
  start?: { path: string; page: number };
  onIndexChange: (index: number) => void;
  onClose: () => void;
  actions: (file: FileEntry) => FileLightboxActions;
}) {
  const fileItem = useFileItem();
  const items = createMemo(() =>
    props.files.map((file) => ({
      ...fileItem(props.baseId, file, props.actions(file)),
      page: props.start?.path === file.path ? props.start.page : undefined,
    })),
  );
  return (
    <Lightbox
      renderers={lightboxRenderers}
      items={items()}
      index={props.index}
      onIndexChange={props.onIndexChange}
      onClose={props.onClose}
    />
  );
}
