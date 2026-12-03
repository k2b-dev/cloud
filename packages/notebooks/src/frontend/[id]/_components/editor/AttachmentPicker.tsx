/**
 * Attachment picker dialog — opened by `/file` slash command and the
 * footer paperclip button. Single mode: accepts any file type. The
 * `kind` (image vs file) is auto-detected server-side from the MIME
 * type and drives whether the markdown insertion is `![...]()` (block
 * image) or `[...]()` (inline file pill).
 *
 * Its dropzone takes dropped files, and a click on it chooses files from
 * this device or from a Cloud app (`chooseFiles`).
 *
 * Selecting (upload OR pick) dispatches `EDITOR_INSERT_ATTACHMENT_EVENT`
 * with {id, kind, filename}. The editor listens, inserts at cursor.
 */

import { chooseFiles } from "@k2b/cloud/browser/files";
import { fileIcons } from "@k2b/stdlib";
import { mutation, query } from "@k2b/stdlib/solid";
import { FileDropzone, useLocale } from "@k2b/ui";
import { Button, Canvas, Dialog, Failed, Notice, Row, Section } from "@k2b/ui/v2";
import { createSignal, For, onCleanup, Show } from "solid-js";
import { apiClient } from "@/api/client";
import { openV2Dialog } from "../../../lib/open-v2-dialog";
import { notebookWorkspaceMessages } from "../../messages";
import { EDITOR_INSERT_ATTACHMENT_EVENT } from "../detail/events";
import type { Attachment, AttachmentRef } from "./attachments-client";
import { formatBytes, uploadFile } from "./attachments-client";

type Props = {
  notebookId: string;
  close: () => void;
};

const fetchList = async (
  notebookId: string,
  signal: AbortSignal,
  loadError: (input: { status: number }) => string,
): Promise<Attachment[]> => {
  const res = await apiClient[":id"].attachments.$get({ param: { id: notebookId } }, { init: { signal } });
  if (!res.ok) throw new Error(loadError({ status: res.status }));
  return await res.json();
};

const dispatchInsert = (att: AttachmentRef) => window.dispatchEvent(new CustomEvent(EDITOR_INSERT_ATTACHMENT_EVENT, { detail: att }));

/** The Tabler name of a file's sign, as v2 takes it: `ti-file-type-pdf text-red-500` → `file-type-pdf`. */
const fileIcon = (att: Attachment) =>
  fileIcons.getFileIcon({ name: att.filename, type: "file", mimeType: att.mimeType }).split(" ")[0]!.replace(/^ti-/, "");

const AttachmentPicker = (props: Props) => {
  const locale = useLocale();
  const t = () => notebookWorkspaceMessages.resolve([locale()]).t;
  const [open, setOpen] = createSignal(true);
  const list = query.create({
    source: () => props.notebookId,
    // the list loads once the dialog opens; the dialog only lives while it is open
    enabled: open,
    load: (notebookId, { abortSignal }) => fetchList(notebookId, abortSignal, t().loadAttachmentsFailed),
  });
  const [reconcileError, setReconcileError] = createSignal<string | null>(null);
  const finish = () => {
    setOpen(false);
    props.close();
  };
  const upload = mutation.create<{ uploaded: Attachment[]; error: string | null }, File[]>({
    mutation: async (files, { abortSignal }) => {
      const uploaded: Attachment[] = [];
      // Sequential to keep order + UI feedback simple.
      for (const file of files) {
        try {
          const att = await uploadFile(props.notebookId, file, abortSignal);
          uploaded.push(att);
        } catch (error) {
          if (abortSignal.aborted) throw error;
          return { uploaded, error: error instanceof Error ? error.message : t().uploadFailed };
        }
      }
      return { uploaded, error: null };
    },
    onSuccess: (outcome) => {
      for (const att of outcome.uploaded) {
        dispatchInsert({ id: att.id, kind: att.kind, filename: att.filename });
      }
      if (!outcome.error) {
        finish();
        return;
      }
      if (outcome.uploaded.length > 0) {
        setReconcileError(null);
        void list.invalidate().catch(() => {
          setReconcileError(t().uploadedReconcileFailed);
        });
      }
    },
  });
  onCleanup(() => upload.abort());

  const handleFiles = (files: File[]) => {
    if (files.length > 0 && !upload.loading()) void upload.mutate([...files]);
  };

  const pick = (att: Attachment) => {
    dispatchInsert({ id: att.id, kind: att.kind, filename: att.filename });
    finish();
  };

  return (
    <Dialog
      title={t().attach}
      mark={{ icon: "paperclip" }}
      open={open()}
      onOpenChange={(next) => {
        if (!next) finish();
      }}
      foot={<Button onClick={finish}>{t().cancel}</Button>}
    >
      {/* k2b-ui gap: no v2 drop area for files of any kind (ImageInput takes one image). The v1 dropzone stays, drawn
          in a Canvas on the dialog's text edge (note.port.css). */}
      <Canvas label={t().attachmentDropTitle}>
        <div class="nb-attach-drop">
          <FileDropzone
            title={t().attachmentDropTitle}
            subtitle={t().attachmentDropSubtitle}
            hint={t().attachmentLimit}
            busy={upload.loading()}
            // A click chooses from this device or from a Cloud app; either way the files take the upload path below.
            // No `maxBytes`: a notebook has no attachment count and its size limit is per file, so there is no total.
            choose={() => chooseFiles({ multiple: true })}
            onDrop={handleFiles}
          />
        </div>
      </Canvas>

      <Show when={upload.error()?.message ?? upload.data()?.error}>{(error) => <Notice tone="bad">{error()}</Notice>}</Show>

      <Show when={reconcileError()}>{(warning) => <Notice tone="warn">{warning()}</Notice>}</Show>

      <Show when={list.error()}>{(error) => <Failed text={error().message} onRetry={() => void list.refresh()} />}</Show>

      {/* Existing attachments: pick one to reuse it without a new upload. */}
      <Show when={(list.data() ?? []).length > 0}>
        <Section title={t().reuseExisting} level={3}>
          <For each={list.data() ?? []}>
            {(att) => <Row lines={[att.filename]} icon={fileIcon(att)} time={formatBytes(att.sizeBytes)} onOpen={() => pick(att)} />}
          </For>
        </Section>
      </Show>
    </Dialog>
  );
};

/** Open the picker dialog. Used by `/file` slash command + footer button. */
export const openAttachmentPicker = (notebookId: string, locale = document.documentElement.lang): Promise<void> =>
  openV2Dialog<void>((close) => <AttachmentPicker notebookId={notebookId} close={() => close()} />, locale);
