import { previewSourceKind } from "@k2b/cloud/shared";

/**
 * What a capability view shows of a file: an image as itself, a PDF or office document as its first page. Both come
 * from the large preview Files' details panel already draws. Other files have no picture.
 */
export const entryPictureKind = (name: string): "image" | "page" | null => {
  const kind = previewSourceKind(name);
  return kind === "image" ? "image" : kind === "pdf" || kind === "office" ? "page" : null;
};
