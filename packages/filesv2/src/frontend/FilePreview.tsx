import { Button, lightboxRenderers, Placeholder, useLocale } from "@k2b/ui";
import { Lightbox } from "@k2b/ui/v2";
import { createMemo, createSignal, Show } from "solid-js";
import type { FileEntry } from "../contracts";
import { hasPdfSignature, PDF_HEADER_WINDOW } from "../pdf-body";
import { useBrowserMessages } from "./browser-messages";
import { type FileLightboxActions, fileLightboxItem } from "./file-lightbox";
import { previewKind, readPreview } from "./file-preview";
import { useFilesMessages } from "./messages";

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

/** Hold the folder's items steady while the browser follows the current file. */
export function FolderPreview(props: {
  baseId: string;
  files: readonly FileEntry[];
  index: number;
  onIndexChange: (index: number) => void;
  onClose: () => void;
  actions: (file: FileEntry) => FileLightboxActions;
}) {
  const fileItem = useFileItem();
  const items = createMemo(() => props.files.map((file) => fileItem(props.baseId, file, props.actions(file))));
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

/** The inspector and folder description use the same file adapter and cancellation as the modal. */
export default function FilePreview(props: { baseId: string; entry: FileEntry; onDownload: () => void; onNotPdf?: () => void }) {
  const b = useBrowserMessages();
  const f = useFilesMessages();
  const fileItem = useFileItem();
  const [invalid, setInvalid] = createSignal<FileEntry>();
  const item = createMemo(() => {
    const entry = props.entry;
    const view = fileItem(props.baseId, entry, { onDownload: props.onDownload });
    if (previewKind(entry) !== "pdf") return view;
    return {
      ...view,
      src: async (signal: AbortSignal) => {
        const blob = await readPreview(props.baseId, entry, signal, b().previewFailed);
        const header = new Uint8Array(await blob.slice(0, PDF_HEADER_WINDOW).arrayBuffer());
        signal.throwIfAborted();
        if (!hasPdfSignature(header)) {
          setInvalid(entry);
          props.onNotPdf?.();
          throw new Error(b().notPdf);
        }
        const url = URL.createObjectURL(blob);
        signal.addEventListener("abort", () => URL.revokeObjectURL(url), { once: true });
        return url;
      },
    };
  });
  return (
    <Show
      when={invalid() !== props.entry}
      fallback={
        <Placeholder
          state="error"
          icon="ti ti-file-alert"
          title={b().notPdf}
          description={b().notPdfDescription}
          action={
            <Button size="sm" variant="secondary" onClick={props.onDownload}>
              {f().download}
            </Button>
          }
        />
      }
    >
      <Lightbox embedded initialFit="page" items={[item()]} renderers={lightboxRenderers} />
    </Show>
  );
}
