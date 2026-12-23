import { chooseFiles, SAVE_FILES_ICON, type SaveFileSource, saveFiles, saveFilesLabel } from "@k2b/cloud/browser/files";
import { mutation } from "@k2b/stdlib/solid";
import { fileKindLabel, formatFileViewSize, lightboxRenderers } from "@k2b/ui";
import { Button, confirm, FileDropTarget, Lightbox, type LightboxItem, List, Row, useLocale, useToast } from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, For, type JSX, Show } from "solid-js";
import { apiClient } from "@/api/client";
import {
  attachmentMediaType,
  isPlayableVideoType,
  MAX_TASK_ATTACHMENT_SIZE_BYTES,
  MAX_TASK_ATTACHMENTS,
  type SpaceItemAttachment,
} from "@/contracts";
import { readResponseError } from "../../../lib/response";
import { useSpaceMessages } from "../../messages";

const MAX_IMAGE_LONGEST_SIDE = 2048;
const MEDIA_ACCEPT = "image/*,.svg,video/*,.mov,.m4v";

export default function TaskAttachmentsSection(props: {
  spaceId: string;
  itemId: string;
  attachments: SpaceItemAttachment[];
  canWrite: boolean;
  onChanged: () => void;
  /** Put the media action beside the other ways to attach something to this item. */
  children?: (addMedia: JSX.Element) => JSX.Element;
}) {
  const t = useSpaceMessages();
  const toast = useToast();
  const locale = useLocale();
  const [attachments, setAttachments] = createSignal([...props.attachments]);
  const [lightboxIndex, setLightboxIndex] = createSignal<number | null>(null);

  createEffect(() => {
    props.itemId;
    setAttachments([...props.attachments]);
  });

  const contentUrl = (attachment: SpaceItemAttachment, download = false) =>
    `/api/spaces/${encodeURIComponent(props.spaceId)}/items/${encodeURIComponent(props.itemId)}/attachments/${encodeURIComponent(attachment.id)}/content${download ? "?download=true" : ""}`;
  /** "Save to Files" reads the same download the Download action serves. */
  const saveSource = (attachment: SpaceItemAttachment): SaveFileSource => ({
    name: attachment.filename,
    content: contentUrl(attachment, true),
    mediaType: attachment.mimeType,
    size: attachment.sizeBytes,
  });
  const isVideo = (attachment: SpaceItemAttachment) => isPlayableVideoType(attachment.mimeType);
  /** Images and playable videos, videos first; other files are not shown. */
  const media = createMemo(() => [...attachments().filter(isVideo), ...attachments().filter((attachment) => attachment.kind === "image")]);
  const meta = (attachment: SpaceItemAttachment) =>
    `${fileKindLabel({ name: attachment.filename, mediaType: attachment.mimeType }, locale())} · ${formatFileViewSize(attachment.sizeBytes, locale())}`;

  const transformImage = async (file: File): Promise<File> => {
    const { img } = await import("./image-tools");
    const source = await img.create(file);
    const longest = Math.max(source.width, source.height);
    const resized =
      longest > MAX_IMAGE_LONGEST_SIDE
        ? await (source.width >= source.height ? img.resize(MAX_IMAGE_LONGEST_SIDE) : img.resize(undefined, MAX_IMAGE_LONGEST_SIDE))(source)
        : source;
    const base = file.name.replace(/\.[^.]+$/u, "").trim() || "screenshot";
    return img.toFile(`${base}.webp`, "webp", 0.85)(resized);
  };

  /**
   * A video uploads as it is, without transcoding, within the attachment size limit; an image is downscaled first. The
   * picker offers every video, so one that cannot play here says so instead of failing as an image.
   */
  const prepareUpload = async (source: File): Promise<File> => {
    const type = attachmentMediaType(source.name, source.type);
    if (type.startsWith("video/") && !isPlayableVideoType(type)) throw new Error(t.videoTypeUnsupported);
    if (!isPlayableVideoType(type)) return transformImage(source);
    if (source.size > MAX_TASK_ATTACHMENT_SIZE_BYTES)
      throw new Error(t.videoTooLarge({ megabytes: Math.round(MAX_TASK_ATTACHMENT_SIZE_BYTES / 1024 / 1024) }));
    return type === source.type ? source : new File([source], source.name, { type });
  };

  const remaining = () => MAX_TASK_ATTACHMENTS - attachments().length;
  /** Picked or dropped files take the same path: up to the attachment limit, each prepared, then uploaded in order. */
  const upload = mutation.create({
    mutation: async (intent: { files: readonly File[]; itemId: string }, { abortSignal }) => {
      let changed = false;
      const failures: { filename: string; message: string; source: File }[] = [];
      try {
        for (const source of intent.files.slice(0, remaining())) {
          if (abortSignal.aborted) throw new DOMException("Aborted", "AbortError");
          try {
            const file = await prepareUpload(source);
            const form = new FormData();
            form.set("file", file);
            const response = await apiClient[":id"].items[":itemId"].attachments.$post(
              { param: { id: props.spaceId, itemId: intent.itemId } },
              { init: { body: form, signal: abortSignal } },
            );
            if (!response.ok) throw new Error(await readResponseError(response, t.uploadMediaFailed));
            const attachment = await response.json();
            if (props.itemId === intent.itemId) setAttachments((current) => [...current, attachment]);
            changed = true;
          } catch (error) {
            if (abortSignal.aborted) throw error;
            failures.push({ filename: source.name, message: error instanceof Error ? error.message : t.uploadMediaFailed, source });
          }
        }
        // A retry sends only the files that failed, never the successful attachments again.
        intent.files = failures.map((failure) => failure.source);
        const first = failures[0];
        if (first)
          throw new Error(
            failures.length === 1
              ? t.addMediaFileFailed({ filename: first.filename, message: first.message })
              : t.addMediaFilesFailed({ count: failures.length }),
          );
      } finally {
        if (changed) props.onChanged();
      }
    },
    // The drop target and chooser share the batch; neither starts a bound button press.
    onError: (error, _context, run) => toast(error.message, { status: "bad", retry: () => void run.retry() }),
  });
  const uploading = upload.loading;
  const uploadMedia = (files: readonly File[]) => upload.mutate({ files, itemId: props.itemId });

  /**
   * From this device or from a Cloud app, then the same path as dropped files. Files from an app are read into the
   * browser first, so together they stay within what the remaining attachments may hold. The budget counts an image
   * before it is downscaled, so with few attachments left an app image above it is refused, which a device pick
   * would still shrink; bounded memory is worth that rare case.
   */
  const chooseAndUploadMedia = async () => {
    const itemId = props.itemId;
    try {
      const chosen = await chooseFiles({
        accept: MEDIA_ACCEPT,
        multiple: true,
        maxFiles: remaining(),
        maxTotalBytes: remaining() * MAX_TASK_ATTACHMENT_SIZE_BYTES,
      });
      if (chosen.length > 0 && props.itemId === itemId && props.canWrite) await uploadMedia(chosen);
    } catch (error) {
      toast(error instanceof Error ? error.message : t.uploadMediaFilesFailed, { status: "bad" });
    }
  };

  // A deletion belongs to the task: the shown file leaves the Lightbox, which shows the next one or closes.
  const removal = mutation.create({
    mutation: async (intent: { attachment: SpaceItemAttachment; itemId: string }, { abortSignal }) => {
      const response = await apiClient[":id"].items[":itemId"].attachments[":attachmentId"].$delete(
        { param: { id: props.spaceId, itemId: intent.itemId, attachmentId: intent.attachment.id } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readResponseError(response, t.deleteAttachmentFailed));
      if (props.itemId === intent.itemId) {
        setAttachments((current) => current.filter((entry) => entry.id !== intent.attachment.id));
        const left = media().length;
        setLightboxIndex((index) => (index === null || left === 0 ? null : Math.min(index, left - 1)));
      }
      props.onChanged();
    },
    onError: (error, _context, run) => toast(error.message, { status: "bad", retry: () => void run.retry() }),
  });
  const deleteAttachment = async (attachment: SpaceItemAttachment) => {
    if (removal.loading()) return;
    const itemId = props.itemId;
    if (
      await confirm({
        description: t.deleteAttachmentQuestion({ filename: attachment.filename }),
        confirm: t.delete,
        danger: true,
        title: t.deleteAttachment,
      })
    )
      if (itemId === props.itemId && props.canWrite) await removal.mutate({ attachment, itemId });
  };

  /** Every shown attachment in the Lightbox, in the order of the rows, with its deeds in the Lightbox's menu. */
  const lightboxItems = createMemo<LightboxItem[]>(() =>
    media().map((attachment) => ({
      name: attachment.filename,
      meta: meta(attachment),
      file: { path: attachment.filename, mediaType: attachment.mimeType, size: attachment.sizeBytes },
      src: contentUrl(attachment),
      thumbnail: isVideo(attachment) ? undefined : contentUrl(attachment),
      downloadUrl: contentUrl(attachment, true),
      actions: [
        { label: saveFilesLabel(locale()), icon: SAVE_FILES_ICON, onClick: () => void saveFiles([saveSource(attachment)]) },
        ...(props.canWrite
          ? [{ label: t.deleteAttachment, icon: "ti ti-trash", danger: true, onClick: () => void deleteAttachment(attachment) }]
          : []),
      ],
    })),
  );

  const videoKind = (attachment: SpaceItemAttachment) => attachment.filename.match(/\.(\w{2,4})$/u)?.[1]?.toUpperCase();
  const addMedia = (
    <Show when={props.canWrite && remaining() > 0}>
      <Button
        variant="text"
        icon="paperclip"
        busy={uploading()}
        label={uploading() ? t.addingMedia : t.addMedia}
        onClick={() => void chooseAndUploadMedia()}
      >
        {uploading() ? t.addingMedia : t.imageOrVideo}
      </Button>
    </Show>
  );
  return (
    <>
      <Show when={media().length}>
        <List label={t.attachments}>
          <For each={media()}>
            {(attachment, index) => (
              <Row
                mark={
                  isVideo(attachment)
                    ? { icon: "player-play", video: contentUrl(attachment), kind: videoKind(attachment) }
                    : { icon: "photo", image: contentUrl(attachment) }
                }
                lines={[attachment.filename, meta(attachment)]}
                onOpen={() => setLightboxIndex(index())}
                end={
                  <Show when={props.canWrite}>
                    <Button
                      danger
                      variant="ghost"
                      icon="x"
                      label={t.deleteAttachmentNamed({ filename: attachment.filename })}
                      disabled={removal.loading()}
                      onClick={() => void deleteAttachment(attachment)}
                    />
                  </Show>
                }
              />
            )}
          </For>
        </List>
      </Show>
      {props.children ? props.children(addMedia) : addMedia}
      <Show when={props.canWrite}>
        {/* Images and videos dropped anywhere on the open task attach to it. */}
        <FileDropTarget
          label={t.dropToAttachMedia}
          accept={MEDIA_ACCEPT}
          disabled={uploading() || remaining() <= 0}
          onFiles={(files) => void uploadMedia(files)}
        />
      </Show>
      <Show when={lightboxIndex() !== null && lightboxItems().length > 0}>
        <Lightbox
          renderers={lightboxRenderers}
          items={lightboxItems()}
          index={lightboxIndex() ?? 0}
          onIndexChange={setLightboxIndex}
          onClose={() => setLightboxIndex(null)}
        />
      </Show>
    </>
  );
}
