import { chooseFiles, SAVE_FILES_ICON, type SaveFileSource, SaveFilesButton, saveFiles, saveFilesLabel } from "@k2b/cloud/browser/files";
import { mutation } from "@k2b/stdlib/solid";
import {
  FileDropTarget,
  FileGrid,
  fileKindLabel,
  formatFileViewSize,
  IconButton,
  IconButtonLink,
  Lightbox,
  type LightboxItem,
  Tooltip,
  useLocale,
} from "@k2b/ui";
import { Button, confirm, useToast } from "@k2b/ui/v2";
import { createEffect, createMemo, createSignal, Show } from "solid-js";
import { isServer } from "solid-js/web";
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
  const images = createMemo(() => attachments().filter((attachment) => attachment.kind === "image"));
  const videos = createMemo(() => attachments().filter(isVideo));
  /** Images and playable videos; other files are not shown. */
  const media = createMemo(() => [...videos(), ...images()]);
  const meta = (attachment: SpaceItemAttachment) =>
    `${fileKindLabel({ name: attachment.filename, mediaType: attachment.mimeType }, locale())} · ${formatFileViewSize(attachment.sizeBytes, locale())}`;
  /** Every attachment of the task in the Lightbox, in the order of the list: videos first, then images. */
  const lightboxItems = createMemo<LightboxItem[]>(() =>
    media().map((attachment) => ({
      name: attachment.filename,
      meta: meta(attachment),
      file: { path: attachment.filename, mediaType: attachment.mimeType, size: attachment.sizeBytes },
      src: contentUrl(attachment),
      thumbnail: isVideo(attachment) ? undefined : contentUrl(attachment),
      downloadUrl: contentUrl(attachment, true),
      actions: [{ label: saveFilesLabel(locale()), icon: SAVE_FILES_ICON, onClick: () => void saveFiles([saveSource(attachment)]) }],
    })),
  );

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
    try {
      const chosen = await chooseFiles({
        accept: MEDIA_ACCEPT,
        multiple: true,
        maxFiles: remaining(),
        maxTotalBytes: remaining() * MAX_TASK_ATTACHMENT_SIZE_BYTES,
      });
      if (chosen.length > 0) await uploadMedia(chosen);
    } catch (error) {
      toast(error instanceof Error ? error.message : t.uploadMediaFilesFailed, { status: "bad" });
    }
  };

  // Attachment rows are drawn again when the list changes; a deletion belongs to the task.
  const attachmentRemovals = mutation.keyed((attachmentId: string) => {
    const itemId = props.itemId;
    return {
      mutation: async (_: void, { abortSignal }) => {
        const response = await apiClient[":id"].items[":itemId"].attachments[":attachmentId"].$delete(
          {
            param: { id: props.spaceId, itemId, attachmentId },
          },
          { init: { signal: abortSignal } },
        );
        if (!response.ok) throw new Error(await readResponseError(response, t.deleteAttachmentFailed));
        if (props.itemId === itemId) setAttachments((current) => current.filter((entry) => entry.id !== attachmentId));
        props.onChanged();
      },
      onError: (error, _context, run) => toast(error.message, { status: "bad", retry: () => void run.retry() }),
    };
  });
  const DeleteAttachment = (row: { attachment: SpaceItemAttachment }) => {
    const remove = attachmentRemovals(row.attachment.id);
    const ask = async () => {
      if (remove.loading()) return;
      if (
        await confirm({
          description: t.deleteAttachmentQuestion({ filename: row.attachment.filename }),
          confirm: t.delete,
          title: t.deleteAttachment,
        })
      )
        await remove.mutate();
    };
    return (
      <Tooltip.Anchor content={t.deleteAttachment}>
        <IconButton
          size="sm"
          label={t.deleteAttachmentNamed({ filename: row.attachment.filename })}
          variant="ghost"
          loading={remove.loading()}
          onClick={() => void ask()}
        >
          <i class="ti ti-trash" aria-hidden="true" />
        </IconButton>
      </Tooltip.Anchor>
    );
  };

  const openAttachment = (attachment: SpaceItemAttachment) =>
    setLightboxIndex(
      Math.max(
        0,
        media().findIndex((entry) => entry.id === attachment.id),
      ),
    );

  return (
    // Ported from the approved mockup v6 (frame "task", item.port.css): the section's head counts the media and holds the
    // way to add one; the file grid, its drop target and the lightbox draw and play them, in the open item's Canvas.
    <section class="it-sec" data-port="" aria-label={t.attachments}>
      <h3 class="it-sh">
        {t.attachments}
        <Show when={media().length > 0}>
          <em>{media().length}</em>
        </Show>
        <Show when={props.canWrite && attachments().length < MAX_TASK_ATTACHMENTS}>
          <span class="it-sh-act">
            <Button
              variant="text"
              icon="photo-plus"
              failed={false}
              action={() => {
                if (!uploading()) void chooseAndUploadMedia();
              }}
            >
              {uploading() ? t.addingMedia : t.addMedia}
            </Button>
          </span>
        </Show>
      </h3>
      <div class="flex flex-col gap-2">
        <Show when={media().length > 0}>
          {/* Videos as rows first, then images as tiles: the short list keeps the order of the full one. */}
          <FileGrid
            rows={[...videos(), ...images()]}
            getRowId={(attachment) => attachment.id}
            label={t.attachments}
            layout="list"
            limit={5}
            actionVisibility="progressive"
            groups={() => [
              { id: "videos", label: t.videos, rows: videos() },
              { id: "images", label: t.images, rows: images(), layout: "tiles" },
            ]}
            renderPreview={(attachment) =>
              isVideo(attachment) ? (
                /*
                    The first frame shows what the video is; the browser reads only its start. The island replaces its
                    server HTML when it mounts, so only the browser's preview names the video: a server preview would
                    start a load that is cut off and repeated, and in WebKit on Linux (GStreamer) stopping a video while
                    it loads can freeze the page.
                  */
                <span class="spaces-attachment-video">
                  <video
                    src={isServer ? undefined : `${contentUrl(attachment)}#t=0.001`}
                    preload="metadata"
                    muted
                    playsinline
                    tabIndex={-1}
                    aria-hidden="true"
                  />
                  <i class="ti ti-player-play spaces-attachment-video__play" aria-hidden="true" />
                </span>
              ) : (
                <img src={contentUrl(attachment)} alt="" loading="lazy" decoding="async" />
              )
            }
            renderLabel={(attachment) => attachment.filename}
            renderMeta={meta}
            renderActions={(attachment) => (
              <>
                <Tooltip.Anchor content={t.downloadAttachment}>
                  <IconButtonLink
                    size="sm"
                    variant="ghost"
                    href={contentUrl(attachment, true)}
                    download={attachment.filename}
                    label={t.downloadAttachmentNamed({ filename: attachment.filename })}
                  >
                    <i class="ti ti-download" aria-hidden="true" />
                  </IconButtonLink>
                </Tooltip.Anchor>
                <SaveFilesButton size="sm" variant="ghost" files={() => [saveSource(attachment)]} />
                <Show when={props.canWrite}>
                  <DeleteAttachment attachment={attachment} />
                </Show>
              </>
            )}
            onOpen={openAttachment}
          />
        </Show>
        <Show when={props.canWrite}>
          {/* Images and videos dropped anywhere on the open task attach to it. */}
          <FileDropTarget
            label={t.dropToAttachMedia}
            accept={MEDIA_ACCEPT}
            maxFiles={remaining()}
            disabled={uploading() || remaining() <= 0}
            onDrop={(files) => void uploadMedia(files)}
          />
        </Show>
        <Show when={lightboxIndex() !== null && lightboxItems().length > 0}>
          <Lightbox
            items={lightboxItems()}
            index={lightboxIndex() ?? 0}
            onIndexChange={setLightboxIndex}
            onClose={() => setLightboxIndex(null)}
          />
        </Show>
      </div>
    </section>
  );
}
