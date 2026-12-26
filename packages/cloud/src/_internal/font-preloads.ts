/// <reference path="../types/k2b-ui-fonts.d.ts" />
import fontPreset from "@k2b/ui/fonts/onest.css" with { type: "text" };

const preloadLink = (face: string) => {
  const file = new RegExp(`url\\(\\./fonts/(${face}-normal-[0-9a-f]+\\.woff2)\\)`).exec(fontPreset)?.[1];
  if (!file) throw new Error(`The @k2b/ui Onest preset has no face ${face}`);
  return `<link rel="preload" href="/public/fonts/${file}" as="font" type="font/woff2" crossorigin>`;
};

/**
 * Preload tags for the Onest faces that every page sets in its first
 * frame: Latin text at 400, 500 (list titles, medium text) and 600 (headings,
 * buttons, labels).
 *
 * Core serves the faces with `font-display: optional`
 * (`apps/cloud/services/core/scripts/font-assets.ts`): a face that misses the first frame
 * never replaces the fallback on that page, so a late face cannot re-wrap text
 * or change a button's width. Without a preload the browser requests a face
 * only when layout needs it, too late for the first frame, and a first visit
 * would stay in the fallback font. Preloaded, the faces download next to the
 * render-blocking stylesheets and the first frame already uses them.
 *
 * Core serves the faces under `/public/fonts/` with the preset's
 * content-hashed file names (`apps/cloud/services/core/scripts/font-assets.ts`). The
 * preset is bundled as text, so production servers need no `node_modules`.
 */
export const FONT_PRELOAD_LINKS = ["onest-latin-400", "onest-latin-500", "onest-latin-600"].map(preloadLink).join("\n    ");

const BOLD_PRELOAD_LINK = preloadLink("onest-latin-700");
const MONO_PRELOAD_LINK = preloadLink("geist-mono-latin-400");
/**
 * The preload tags of one page: the faces above, and the 700 face when the server's text is bold somewhere (`strong`,
 * `b`, a table's header cell), and Geist Mono when it holds code (`code`, `pre`). Without them the bold words and
 * the code of a note or an answer stay in the fallback font beside Onest on every visit, also with the face in the
 * cache, because layout asks for it after the first frame has begun; a stylesheet that a script adds later then makes
 * them change their width. A page without such text does not load them. Keys (`kbd`) do not count: the frame of every
 * page holds the shortcut of the search, and no page should load a face for that alone.
 */
export const fontPreloadLinks = (body: string) =>
  [
    FONT_PRELOAD_LINKS,
    ...(/<(?:strong|b|th)[\s>]/.test(body) ? [BOLD_PRELOAD_LINK] : []),
    ...(/<(?:code|pre)[\s>]/.test(body) ? [MONO_PRELOAD_LINK] : []),
  ].join("\n    ");

/**
 * A page whose first frame missed a preloaded Onest face keeps the fallback, in Chromium and in WebKit.
 *
 * With `font-display: optional` such a face never replaces the fallback in Chromium. WebKit finishes the download and
 * can then set text it lays out later in Onest (an island's first render, content that replaces the server's), beside
 * the server's text in the fallback, so the same words change their width (#4619).
 *
 * It acts only on faces served with `font-display: optional`, as Core serves them: a `swap` face (the `@k2b/ui` preset
 * of an app outside Cloud, a test fixture) replaces the fallback on the whole page when it arrives, so no page mixes.
 *
 * In the first frame, before it is painted, this script measures a word in each preloaded face: Latin Onest at
 * 400, 500 and 600, normal. A face is missing when the word is as wide with it as without it, against two fallbacks
 * (a sans-serif and a monospace one), so a fallback of the same width cannot pass for Onest. When one is missing, the
 * script takes the `@font-face` rules of Onest out of the page's sheets: every font stack then goes on to what
 * follows it, an app's own font, a literal stack and the `@k2b/ui` tokens alike, and no later layout finds the face.
 * The faces that did make the frame give way in that same frame, so nothing a person saw moves. `data-k2-fonts` on the
 * root says it happened. Other faces (700, italic, Mono, Condensed, scripts outside Latin) are not measured. The next
 * page finds the preloaded faces in the cache.
 */
export const FONT_FALLBACK_HEAD = `<script>requestAnimationFrame(function(){var f=[],d=function(t){var l;try{l=t.cssRules}catch(e){return}for(var i=0;i<l.length;i++){var x=l[i];if(x.styleSheet)d(x.styleSheet);else if(x.type===5&&x.style.getPropertyValue("font-family").replace(/["']/g,"").trim()==="Onest")f.push(x)}};for(var k=0;k<document.styleSheets.length;k++)d(document.styleSheets[k]);if(!f.some(function(x){return x.style.getPropertyValue("font-display").trim()==="optional"}))return;var r=document.documentElement,s=document.createElement("span");s.style.cssText="position:absolute;left:-9999px;visibility:hidden;white-space:nowrap;font-size:32px;font-style:normal";s.textContent="Hamburgefonstiv 0123";r.appendChild(s);var w=function(v){s.style.fontFamily=v;return s.getBoundingClientRect().width},g=function(v){return Math.abs(w('"Onest",'+v)-w(v))<0.5},m=["400","500","600"].some(function(x){s.style.fontWeight=x;return g("system-ui,sans-serif")&&g("monospace")});r.removeChild(s);if(!m)return;r.setAttribute("data-k2-fonts","fallback");f.forEach(function(x){var t=x.parentStyleSheet,l=t.cssRules;for(var i=l.length-1;i>=0;i--)if(l[i]===x){t.deleteRule(i);break}})})</script>`;
