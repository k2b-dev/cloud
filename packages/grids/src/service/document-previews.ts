import { type PreviewSource, PreviewSourceChanged } from "@k2b/cloud/services";
import { z } from "zod";
import type { DocumentArtifact } from "../contracts";
import { openDocumentArtifact } from "./document-issuance";

/** What the platform pictures of a stored Document: a PDF's first page, or an image. Archives and data exports are no picture. */
const PICTURED = new Set(["application/pdf", "image/png", "image/jpeg", "image/webp"]);

/**
 * The preview source of one stored artifact. A Document never changes, so the artifact's hash is its revision; the
 * platform's preview service renders, bounds and caches the picture by it.
 */
export const documentPreviewSource = (documentId: string, artifact: DocumentArtifact): PreviewSource | null =>
  PICTURED.has(artifact.mimeType)
    ? {
        key: `document:${documentId}:${artifact.key}`,
        revision: artifact.sha256,
        name: artifact.filename,
        mediaType: artifact.mimeType,
        size: artifact.sizeBytes,
        locator: JSON.stringify({ documentId, key: artifact.key }),
      }
    : null;

const Locator = z.object({ documentId: z.string().uuid(), key: z.string() });

/** Called only by the platform's preview worker, after the preview route checked that the person may read the Document. */
export const readDocumentPreview = async (source: Pick<PreviewSource, "revision" | "locator">): Promise<Response> => {
  const { documentId, key } = Locator.parse(JSON.parse(source.locator));
  const artifact = await openDocumentArtifact(documentId, key);
  if (!artifact.ok || artifact.data.sha256 !== source.revision) throw new PreviewSourceChanged();
  return new Response(artifact.data.stream());
};
