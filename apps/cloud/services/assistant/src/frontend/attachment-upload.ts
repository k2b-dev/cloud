import type { AiDraftUpload } from "@k2b/cloud/ai";
import { beginAppAction } from "@k2b/cloud/browser/reload";
import { z } from "zod";

const UploadSchema = z.object({ id: z.string(), name: z.string(), mediaType: z.string(), size: z.number() });
const UploadResponseSchema = z.object({ file: UploadSchema });
const ErrorSchema = z.object({ message: z.string() });

/**
 * Uploads one file to `address` and reports its progress from 0 to 100. A request does not report the progress of its body,
 * so this one runs over XMLHttpRequest. Like other writes, it holds automatic app update reloads until it ends. The error
 * says what the server said, or nothing when the server did not answer.
 */
export const uploadAttachment = (address: string, file: File, onProgress?: (percent: number) => void): Promise<AiDraftUpload> =>
  new Promise((resolve, reject) => {
    const finish = beginAppAction();
    const request = new XMLHttpRequest();
    request.open("PUT", address);
    request.responseType = "json";
    request.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable) onProgress?.(Math.min(100, (100 * event.loaded) / event.total));
    });
    request.addEventListener("load", () => {
      finish();
      const stored = UploadResponseSchema.safeParse(request.response);
      if (request.status >= 200 && request.status < 300 && stored.success) resolve(stored.data.file);
      else reject(new Error(ErrorSchema.safeParse(request.response).data?.message));
    });
    const fail = () => {
      finish();
      reject(new Error());
    };
    request.addEventListener("error", fail);
    request.addEventListener("abort", fail);
    const form = new FormData();
    form.append("file", file);
    request.send(form);
  });

const filesAddress = (conversationId: string) => `/api/ai/conversations/${encodeURIComponent(conversationId)}/draft/files`;

/** Those of `files` that the server does not have. Null while nobody knows, such as offline. */
export const missingUploads = async <File extends { id: string }>(
  conversationId: string,
  files: readonly File[],
): Promise<File[] | null> => {
  const response = await fetch(filesAddress(conversationId)).catch(() => null);
  if (!response?.ok) return null;
  const stored = z.object({ files: z.array(UploadSchema) }).safeParse(await response.json().catch(() => null));
  return stored.success ? files.filter((file) => !stored.data.files.some((other) => other.id === file.id)) : null;
};

/** The files of a message that the person discards. One that the text in the input names as well stays. */
export const discardUploads = (conversationId: string, ids: readonly string[]): void => {
  for (const id of ids) void fetch(`${filesAddress(conversationId)}/${id}`, { method: "DELETE" }).catch(() => undefined);
};
