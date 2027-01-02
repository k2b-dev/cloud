import type { AiDraftUpload } from "@k2b/cloud/ai";
import type { createAiChatController } from "@k2b/cloud/ai/solid";
import { type AiComposerAttachment, aiChatAttachments, aiUploadAttachment } from "@k2b/cloud/ai/ui";
import { importOnDemand } from "@k2b/cloud/browser/reload";
import type { ChatAttachment } from "@k2b/ui";
import { createEffect, createSignal, onCleanup, onMount, untrack } from "solid-js";

/** For `createAiChatController`: uploads with progress. The code comes with the first file. */
export const uploadWithProgress = (address: string, file: File, onProgress?: (percent: number) => void): Promise<AiDraftUpload> =>
  importOnDemand(() => import("./attachment-upload")).then((upload) => {
    if (!upload) throw new Error("upload_module_unavailable");
    return upload.uploadAttachment(address, file, onProgress);
  });

type State = { state: "uploading"; progress: number } | { state: "failed" | "waiting" };

/**
 * Uploads the files of the fields while the person writes, so sending does not wait for them. Every local file in a field
 * whose chat exists starts by itself, and once it is stored, the field gets the uploaded file in its place, which saves it
 * with the draft. Each shows its progress, a failure with "Upload again", or offline that it waits for the network.
 */
export const createFieldUploads = (input: {
  chat: Pick<ReturnType<typeof createAiChatController>, "uploadFile" | "draftFileUrl" | "hasEnded">;
  /** The fields whose chat exists, by the ID of the chat. */
  fields: () => Iterable<readonly [conversationId: string, attachments: readonly AiComposerAttachment[]]>;
  /** Puts `attachments` into the field of this chat, which need not be the open one, and sees to it that they are saved. */
  replace: (conversationId: string, attachments: AiComposerAttachment[]) => void;
  /** The server took a file not, such as over a limit, and says why. */
  refused: (conversationId: string, reason: string) => void;
  /** The file of this refusal uploads again or left the field, so the reason is no news any more. */
  refusalOver: (conversationId: string, reason: string) => void;
  text: () => { uploadAgain: string; waitingForNetwork: string };
}) => {
  /** A chat that the person lost takes no file, and a file of theirs never becomes one of that chat. */
  const fields = () => [...input.fields()].filter(([conversationId]) => !input.chat.hasEnded(conversationId));
  const [states, setStates] = createSignal<Record<string, State>>({});
  /** The local picture of an uploaded image, so that it does not load again. */
  const previews = new Map<string, string | undefined>();
  const refusals = new Map<string, [conversationId: string, reason: string]>();
  const endRefusal = (id: string) => {
    const refusal = refusals.get(id);
    if (refusals.delete(id) && refusal && ![...refusals.values()].some((other) => other[1] === refusal[1])) input.refusalOver(...refusal);
  };
  const setState = (id: string, state: State | null) =>
    setStates(({ [id]: _, ...others }) => (state ? { ...others, [id]: state } : others));

  const start = (conversationId: string, record: Extract<AiComposerAttachment, { file: File }>) => {
    endRefusal(record.id);
    if (!navigator.onLine) return setState(record.id, { state: "waiting" });
    setState(record.id, { state: "uploading", progress: 0 });
    void input.chat
      .uploadFile(conversationId, record.file, (progress) => setState(record.id, { state: "uploading", progress }))
      .then(
        (stored) => {
          previews.set(stored.id, aiChatAttachments([record])[0]?.previewUrl);
          for (const [id, attachments] of untrack(fields))
            if (attachments.some((other) => other.id === record.id))
              input.replace(
                id,
                attachments.map((other) => (other.id === record.id ? aiUploadAttachment(stored) : other)),
              );
          setState(record.id, null);
        },
        (error: unknown) => {
          // Once they may read the chat again, the file starts by itself.
          if (untrack(() => input.chat.hasEnded(conversationId))) return setState(record.id, null);
          setState(record.id, { state: navigator.onLine ? "failed" : "waiting" });
          if (!(error instanceof Error && error.message)) return;
          refusals.set(record.id, [conversationId, error.message]);
          input.refused(conversationId, error.message);
        },
      );
  };
  createEffect(() => {
    const shown = new Set(fields().flatMap(([, attachments]) => attachments.map(({ id }) => id)));
    for (const id of refusals.keys()) if (!shown.has(id)) untrack(() => endRefusal(id));
    for (const [conversationId, attachments] of fields())
      for (const record of attachments) if ("file" in record && !untrack(states)[record.id]) untrack(() => start(conversationId, record));
  });
  onMount(() => {
    const resume = () => {
      for (const [conversationId, attachments] of fields())
        for (const record of attachments) if ("file" in record && states()[record.id]?.state === "waiting") start(conversationId, record);
    };
    window.addEventListener("online", resume);
    onCleanup(() => window.removeEventListener("online", resume));
  });

  return {
    /** What the field of this chat shows of each attachment: the state of its upload, otherwise the attachment itself. */
    shown: (
      conversationId: string | null,
      attachments: readonly AiComposerAttachment[],
      options: Pick<NonNullable<Parameters<typeof aiChatAttachments>[1]>, "onShowText" | "locale"> = {},
    ): ChatAttachment[] =>
      aiChatAttachments(attachments, {
        ...options,
        uploadUrl: (id) => previews.get(id) ?? (conversationId ? input.chat.draftFileUrl(conversationId, id) : null),
      }).map((attachment, index): ChatAttachment => {
        const record = attachments[index]!;
        const upload = states()[record.id];
        if (!upload || !("file" in record)) return attachment;
        if (upload.state === "uploading") return { ...attachment, progress: upload.progress };
        const action =
          upload.state === "failed" && conversationId
            ? {
                id: "upload-again",
                label: input.text().uploadAgain,
                icon: "ti ti-alert-circle",
                variant: "danger" as const,
                onSelect: () => void start(conversationId, record),
              }
            : { id: "waiting", label: input.text().waitingForNetwork, icon: "ti ti-wifi-off", disabled: true, onSelect: () => {} };
        return { ...attachment, action };
      }),
  };
};
