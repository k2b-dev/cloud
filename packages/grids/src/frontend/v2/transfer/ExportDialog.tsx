import { text } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
import { Button, Canvas, Dialog, Icon } from "@k2b/ui/v2";
import type { JSX } from "solid-js";
import { transferMessages } from "./messages";
import type { ExportBase } from "./transfer-model";

export type ExportDialogProps = {
  base: ExportBase;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Preparation, download and recovery belong to the owning transfer screen. */
  action: JSX.Element;
  status?: JSX.Element;
};

/** A file's size as the mockup writes it: decimal units in the page's language ("24 MB", "310 MB"). */
export const fileSize = (bytes: number, locale: string) => text.pprintBytes(bytes, { mode: "si", locale });

/** One SQLite file contains the base and its attachments; access grants stay with the installation. */
export default function ExportDialog(props: ExportDialogProps) {
  const locale = useLocale();
  const t = () => transferMessages.resolve([locale()]).t;
  return (
    <Dialog
      title={t().exportTitle({ name: props.base.name })}
      mark={props.base.sign}
      open={props.open}
      onOpenChange={props.onOpenChange}
      foot={
        <>
          <Button onClick={() => props.onOpenChange(false)}>{t().cancel}</Button>
          {props.action}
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
              <span class="gt-meta">{props.base.bytes === null ? t().sizeUnknown : fileSize(props.base.bytes, locale())}</span>
            </div>
          </div>
          <p class="gt-lead">{t().exportHolds({ tables: props.base.tables })}</p>
          {props.status}
        </div>
      </Canvas>
    </Dialog>
  );
}
