import { text } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import { Button, Canvas, Check, Dialog, Icon } from "@k2b/ui/v2";
import { createSignal, Show } from "solid-js";
import { transferMessages } from "./messages";
import type { ExportBase } from "./transfer-model";

export type ExportDialogProps = {
  base: ExportBase;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The download starts: the database file, and with `files` the base's files as a ZIP beside it. */
  onDownload: (options: { files: boolean }) => void;
};

/** A file's size as the mockup writes it: decimal units in the page's language ("24 MB", "310 MB"). */
export const fileSize = (bytes: number, locale: string) => text.pprintBytes(bytes, { mode: "si", locale });

/**
 * Exporting a base (mockup `cloud-dev/grids-v2-neu` v19, part 7, "Werkstatt exportieren"): the base's sign and name in
 * the head, the file it gets with its size, one sentence of what the file holds and what not, and the choice to add
 * the files as a ZIP. Rights never travel in the file. Body markup and CSS from the mockup
 * (`styles/grids-transfer.port.css`); `Dialog` and `Check` of @k2b/ui give the frame and the behaviour.
 */
export default function ExportDialog(props: ExportDialogProps) {
  const locale = useLocale();
  const t = () => transferMessages.resolve([locale()]).t;
  const [files, setFiles] = createSignal(false);
  return (
    <Dialog
      title={t().exportTitle({ name: props.base.name })}
      mark={props.base.sign}
      open={props.open}
      onOpenChange={props.onOpenChange}
      foot={
        <>
          <Button onClick={() => props.onOpenChange(false)}>{t().cancel}</Button>
          <Button variant="primary" icon="download" onClick={() => props.onDownload({ files: files() })}>
            {t().download}
          </Button>
        </>
      }
    >
      <Canvas label={t().exportTitle({ name: props.base.name })}>
        <div class="gt-body">
          <div class="gt-file">
            <span class="gt-mark" style={{ "--c": "#0f766e" }}>
              <Icon name="database" />
            </span>
            <div class="gt-file-name">
              <b>{props.base.fileName}</b>
              <span class="gt-meta">{fileSize(props.base.bytes, locale())}</span>
            </div>
          </div>
          <p class="gt-lead">{t().exportHolds({ tables: props.base.tables })}</p>
        </div>
      </Canvas>
      <Show when={props.base.filesBytes > 0}>
        <Check label={t().withFiles({ size: fileSize(props.base.filesBytes, locale()) })} checked={files()} onChange={setFiles} />
      </Show>
    </Dialog>
  );
}
