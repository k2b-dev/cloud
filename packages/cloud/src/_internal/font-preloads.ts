/// <reference path="../types/k2b-ui-fonts.d.ts" />
import plexPreset from "@k2b/ui/fonts/plex.css" with { type: "text" };

/**
 * Preload tags for the IBM Plex Sans faces that every page sets in its first
 * frame: Latin text at 400, 500 (list titles, medium text) and 600 (headings,
 * buttons, labels).
 *
 * Core serves the faces with `font-display: optional`
 * (`packages/core/scripts/font-assets.ts`): a face that misses the first frame
 * never replaces the fallback on that page, so a late face cannot re-wrap text
 * or change a button's width. Without a preload the browser requests a face
 * only when layout needs it, too late for the first frame, and a first visit
 * would stay in the fallback font. Preloaded, the faces download next to the
 * render-blocking stylesheets and the first frame already uses them.
 *
 * Core serves the faces under `/public/fonts/` with the preset's
 * content-hashed file names (`packages/core/scripts/font-assets.ts`). The
 * preset is bundled as text, so production servers need no `node_modules`.
 */
export const FONT_PRELOAD_LINKS = ["400", "500", "600"]
  .map((weight) => {
    const file = new RegExp(`url\\(\\./fonts/(ibm-plex-sans-latin-${weight}-normal-[0-9a-f]+\\.woff2)\\)`).exec(plexPreset)?.[1];
    if (!file) throw new Error(`The @k2b/ui Plex preset has no Latin IBM Plex Sans ${weight} face`);
    return `<link rel="preload" href="/public/fonts/${file}" as="font" type="font/woff2" crossorigin>`;
  })
  .join("\n    ");

/**
 * Every font stack of `@k2b/ui` and Cloud that names IBM Plex Sans, without it: what a page shows once the Sans faces
 * missed its first frame (`FONT_FALLBACK_HEAD`). Keep in step with the stacks (font-preloads.test.ts reads them).
 */
export const FONT_FALLBACK_STACKS: Readonly<Record<string, string>> = {
  "--k2b-font-sans": "ui-sans-serif, system-ui, sans-serif",
  "--k2-font": "system-ui, sans-serif",
  "--font-sans": 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  "--font-condensed": '"IBM Plex Sans Condensed", system-ui, sans-serif',
};

/**
 * A page whose first frame missed a preloaded Plex Sans face keeps the fallback for good, in every engine.
 *
 * With `font-display: optional` such a face never replaces the fallback in Chromium. WebKit finishes the download and
 * then sets text it lays out later in Plex (an island's first render, content that replaces the server's), beside the
 * server's text in the fallback, so the same words change their width (#4619). In the first frame, before it is
 * painted, this script measures a word in each preloaded weight: as wide as in the fallback means the face is missing,
 * and the page drops Plex Sans from its stacks. The faces that did make the frame give way in that same frame, so
 * nothing a person saw moves. The next page finds the faces in the cache.
 */
export const FONT_FALLBACK_HEAD = [
  `<style>:root[data-k2-fonts="fallback"],:root[data-k2-fonts="fallback"] :is(.k2-ui,.k2b-ui){${Object.entries(FONT_FALLBACK_STACKS)
    .map(([name, stack]) => `${name}:${stack}`)
    .join(";")}}</style>`,
  `<script>requestAnimationFrame(function(){var r=document.documentElement,s=document.createElement("span");s.style.cssText="position:absolute;left:-9999px;visibility:hidden;white-space:nowrap;font-size:32px";s.textContent="Hamburgefonstiv 0123";r.appendChild(s);var w=function(f){s.style.fontFamily=f;return s.getBoundingClientRect().width},m=["400","500","600"].some(function(x){s.style.fontWeight=x;return Math.abs(w('"IBM Plex Sans",system-ui,sans-serif')-w("system-ui,sans-serif"))<0.5});r.removeChild(s);if(m)r.setAttribute("data-k2-fonts","fallback")})</script>`,
].join("");
