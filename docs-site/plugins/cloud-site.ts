import type { FibelPage, FibelPlugin } from "@k2b/fibel";
import { renderFontPreloads } from "../src/font-assets";
import { renderSolidImportMap } from "../src/solid-import-map";

// Keep the showcase layout and component styles out of the three-column reader.
function pageStyles(page: FibelPage): string[] {
  const collection = page.collection?.id;
  if (!collection) return ["generated/cloud-ui.css", "home.css"];
  if (collection === "ui") return ["generated/cloud-ui.css", "ui-catalog.css", "ui-topics.css", "ui-components.css"];
  if (collection === "apps") {
    return ["generated/tabler.css", "app-navigation.css", ...(page.layout === "full" ? ["api-reference.css"] : [])];
  }
  if (collection === "docs" && page.layout === "full") return ["docs-overview.css"];
  return [];
}

export function cloudSitePlugin(): FibelPlugin {
  return {
    name: "cloud-site",
    setup(context) {
      const assets = `${context.config.routing.basePath}${context.config.routing.assetsPath}`;
      // The fixed bar shrinks inside its reserved space. Changing it never reflows a scrolled article.
      context.bodyItems.push((page) =>
        page.collection
          ? `<script>{
        const compact = () => document.documentElement.toggleAttribute("data-compact-nav", scrollY >= 24);
        compact();
        addEventListener("scroll", compact, { passive: true });
        addEventListener("pageshow", compact);
        document.addEventListener("keydown", event => {
          if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
              event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
          const toggle = document.querySelector('[data-nav-toggle][aria-expanded="true"]');
          if (!toggle?.getClientRects().length || document.querySelector('[data-search-dialog]:not(.hidden), [data-locale-trigger][aria-expanded="true"]')) return;
          event.preventDefault();
          toggle.click();
          toggle.focus({ preventScroll: true });
        });
      }</script>`
          : "",
      );
      // Links shared before the screen directory and the TypeScript heading still reach their examples.
      context.bodyItems.push((page) => {
        if (page.href === "/en/code/shared-inbox")
          return `<script>if (location.hash === "#see-it") location.replace("#write-the-rule-in-typescript");</script>`;
        if (page.href === "/en/ui/chart")
          return `<script>{
            const follow = () => {
              if (/^#(live|code|props|states|more)$/.test(location.hash))
                location.replace("/en/ui/chart/examples" + location.search + location.hash);
            };
            window.addEventListener("hashchange", follow);
            follow();
          }</script>`;
        if (page.href !== "/en/ui/v2/screens") return "";
        return `<script>{
          const follow = () => {
            if (!location.hash) return;
            const id = location.hash.slice(1);
            // The old outline linked to headings, the showcase linked to recipe IDs.
            const link = [...document.querySelectorAll(".ui-screen-links a[id]")].find(
              a => a.id === id || a.textContent.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-") === id
            );
            if (link) location.replace(link.href + location.search);
          };
          window.addEventListener("hashchange", follow);
          follow();
        }</script>`;
      });
      context.headTags.push((page) =>
        [
          page.collection
            ? `<link rel="preload" href="${assets}/fonts/geist-latin-wght-normal.woff2" as="font" type="font/woff2" crossorigin>`
            : "",
          !page.collection || page.collection.id === "ui" ? renderFontPreloads(assets, true) : "",
          renderSolidImportMap(assets),
          ...(page.collection
            ? [
                `<noscript><style>@media(max-width:63.999rem){.fibel-reader [data-sidebar]{position:static;transform:none;translate:none;width:100%;height:auto;max-height:40vh}.fibel-reader [data-nav-toggle]{display:none}}</style></noscript>`,
              ]
            : []),
          ...["homepage.css", "code-area.css", ...pageStyles(page), ...(page.collection ? ["reader.css"] : [])].map(
            (stylesheet) => `<link rel="stylesheet" href="${assets}/${stylesheet}">`,
          ),
        ].join("\n    "),
      );
    },
  };
}
