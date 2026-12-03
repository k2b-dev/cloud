import { Show } from "solid-js";
import { useFilePick } from "./behavior/files";
import { useFileDropMessages } from "./file-drop-messages";
import { Icon } from "./icon";
import { safeProps } from "./safe-props";

// File drops live here, not with the controls: a page without them loads none of their code.

export type FileDropProps = {
  /** Called with the files a person dropped or picked that pass `accept` and `maxSize`. */
  onFiles: (files: File[]) => void;
  /** Called with the files `accept` or `maxSize` ruled out, to say why. */
  onReject?: (files: File[]) => void;
  /** The kinds of file it takes, as an input's `accept` ("image/*,.pdf"); every kind without it. */
  accept?: string;
  /** The largest file it takes, in bytes. */
  maxSize?: number;
  /** One file at a time; several by default. */
  single?: boolean;
  /** A quiet note after the way to pick, such as "bis 50 MB je Datei". */
  hint?: string;
  disabled?: boolean;
};

/**
 * A place to drop files or pick them, such as in a dialog that attaches files (approved Notebooks proposal of 03.12.):
 * a thin dashed edge on the column's text edges, "Drag files here" and a quiet "or Choose files · hint". While files
 * are dragged over it, its edge is whole in the app's colour over its tint and it says "Release to attach". On a
 * touch screen, where nothing is dragged, it is the framed "Choose files" and the hint. Pasted files arrive too while
 * the focus is in it.
 */
export const FileDrop = (incoming: FileDropProps) => {
  const props = safeProps(incoming);
  const t = useFileDropMessages();
  const pick = useFilePick(() => ({
    onValueChange: (files) => {
      if (files.length) props.onFiles(files);
    },
    onReject: (files) => props.onReject?.(files),
    accept: props.accept,
    maxSize: props.maxSize,
    multiple: !props.single,
    disabled: props.disabled,
  }));
  return (
    <pick.Root class="k2-file-drop" data-k2-part="FileDrop">
      <pick.Dropzone class="k2-file-drop-zone">
        <Icon name="cloud-upload" />
        <Icon name="download" />
        <span class="k2-file-drop-words">{t().drag}</span>
        <span class="k2-file-drop-release">{t().release}</span>
        <span class="k2-file-drop-note">
          {t().or}{" "}
          <pick.Trigger class="k2-btn" data-k2-part="Button" data-variant="text">
            <span class="k2-btn-label">{t().choose}</span>
          </pick.Trigger>
          <Show when={props.hint}>{(hint) => <> · {hint()}</>}</Show>
        </span>
        {/* on a touch screen, where nothing is dragged: the framed button and the hint */}
        <span class="k2-file-drop-touch">
          <pick.Trigger class="k2-btn" data-k2-part="Button" data-variant="secondary">
            <Icon name="paperclip" />
            <span class="k2-btn-label">{t().choose}</span>
          </pick.Trigger>
          <Show when={props.hint}>{(hint) => <span class="k2-file-drop-hint">{hint()}</span>}</Show>
        </span>
      </pick.Dropzone>
      <pick.Input />
    </pick.Root>
  );
};

export type FileDropTargetProps = {
  /** What a drop does, such as "Zum Einfügen an der Cursorstelle loslassen": it shows while files are dragged in. */
  label: string;
  /** Called with the files dropped anywhere on the page that pass `accept`. */
  onFiles: (files: File[]) => void;
  accept?: string;
  disabled?: boolean;
};

/**
 * The whole page as a place to drop files, such as a note that takes files at the caret: while files are dragged over
 * the window, its place (the nearest positioned part, a `Pane`) shows a dashed edge in the app's colour over a light
 * tint with `label` in a pill in its middle; a drop anywhere on the page hands the files over. Nothing shows otherwise.
 */
export const FileDropTarget = (incoming: FileDropTargetProps) => {
  const props = safeProps(incoming);
  const pick = useFilePick(() => ({
    onValueChange: (files) => {
      if (files.length) props.onFiles(files);
    },
    accept: props.accept,
    multiple: true,
    disabled: props.disabled,
  }));
  return (
    <pick.Root class="k2-file-target" data-k2-part="FileDropTarget">
      <pick.Dropzone class="k2-file-target-zone" target="document">
        <span class="k2-file-target-pill">
          <Icon name="download" />
          {props.label}
        </span>
      </pick.Dropzone>
      <pick.Input />
    </pick.Root>
  );
};
