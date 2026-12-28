/**
 * The fonts part of Cloud's page head, for a repository test that draws a page as Cloud serves it: the preloads of the
 * Latin Plex Sans faces and the first-frame check that keeps a page whose faces came late in the fallback (#4619).
 * Tests only; apps get the head from Cloud itself.
 */
export { FONT_FALLBACK_HEAD, FONT_PRELOAD_LINKS, fontPreloadLinks } from "../../packages/cloud/src/_internal/font-preloads";
