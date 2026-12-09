/** The renderers of PDFs, preview PDFs and text that the Lightbox draws with (#6121). */
export type LightboxRenderers = typeof import("./lightbox-renderers");

/**
 * Loads the renderers of PDFs, preview PDFs and text for the v2 `Lightbox` (`renderers={lightboxRenderers}`), on a page
 * with the full stylesheet of `@k2b/ui`. The import stands here, in the caller's code, so an island built from
 * `@k2b/ui/v2` alone never reaches these v1 modules, not even lazily.
 */
export const lightboxRenderers = (): Promise<LightboxRenderers> => import("./lightbox-renderers");
