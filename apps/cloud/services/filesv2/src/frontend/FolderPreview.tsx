import { lightboxRenderers, useLocale } from "@k2b/ui";
import { Lightbox } from "@k2b/ui/v2";
import { createMemo } from "solid-js";
import type { BaseSummary, FileEntry } from "../contracts";
import { useBrowserMessages } from "./browser-messages";
import { type FileLightboxActions, fileFacts, fileLightboxItem } from "./file-lightbox";
import { useFilesMessages } from "./messages";
import { rowDates } from "./row-dates";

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
  base: BaseSummary;
  /** The time and the zone of the page, for the dates in the details. */
  dates?: { now: string; timeZone: string };
  files: readonly FileEntry[];
  index: number;
  /** Where the small view of a document stood when it was opened large. */
  start?: { path: string; page: number };
  onIndexChange: (index: number) => void;
  onClose: () => void;
  actions: (file: FileEntry) => FileLightboxActions;
}) {
  const fileItem = useFileItem();
  const b = useBrowserMessages();
  const t = useFilesMessages();
  const locale = useLocale();
  const items = createMemo(() => {
    const dates = rowDates(locale(), props.dates, b());
    const words = { modified: t().modified, modifiedBy: b().modifiedBy, location: b().location, personal: b().personal };
    return props.files.map((file) => ({
      ...fileItem(props.base.id, file, props.actions(file)),
      facts: fileFacts(props.base, file, (iso) => dates(iso).exact, words, locale()),
      page: props.start?.path === file.path ? props.start.page : undefined,
    }));
  });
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
