import type { FibelPage, FibelPlugin } from "@k2b/fibel";

const apps: Record<string, string> = {
  "": "layout-grid",
  api: "braces",
  assistant: "sparkles",
  contacts: "address-book",
  mail: "mail",
  notebooks: "notebook",
  spaces: "layers-intersect",
  grids: "table",
  filesv2: "folder",
  venue: "building-store",
  quotes: "quote",
  tools: "tools",
  weather: "cloud-rain",
  core: "box",
  accounts: "users",
  oauth: "key",
  "proxy-auth": "shield-lock",
  "api-docs": "code",
  dashboard: "layout-dashboard",
  "gateway-ops": "route",
  "ipa-hosts": "server",
  pulse: "activity",
  "cloud-login": "login",
  chat: "message",
};

const topics: Record<string, string> = {
  "/": "layout-grid",
  "/charts": "chart-line",
  "/getting-started": "rocket",
  "/pwa": "device-tablet",
  "/v2/rules": "ruler",
  "/v2/forms-and-input": "forms",
  "/v2/lists-and-tables": "table",
  "/v2/actions-and-menus": "pointer",
  "/v2/identity": "user-circle",
  "/v2/filter-sort-group": "filter",
  "/v2/states-and-notices": "bell",
  "/v2/frame": "layout",
  "/v2/dialogs-and-overlays": "window",
  "/v2/record-and-detail": "list-details",
  "/v2/content": "typography",
  "/v2/screens": "layout-dashboard",
};

const guides: Record<string, string> = {
  "/accounts": "users",
  "/ai": "sparkles",
  "/automation": "bolt",
  "/build": "hammer",
  "/conventions": "ruler",
  "/data": "database",
  "/frontend": "layout",
  "/identity": "shield-lock",
  "/operations": "settings",
  "/platform": "layers-intersect",
  "/reference": "book",
  "/server": "server",
};

// Supply site metadata before Fibel assembles navigation, search and page links.
export function pageMetadataPlugin(): FibelPlugin {
  const movedHeadings = new Map<FibelPage, string[][]>();
  return {
    name: "page-metadata",
    setup(context) {
      // A shared link to a heading can predate the split into guide and automation.
      // Fragments never reach the server, so follow a moved heading in the browser.
      context.bodyItems.push((page) => {
        const moved = movedHeadings.get(page);
        if (!moved?.length) return "";
        return `<script>{
          const moved = new Map(${JSON.stringify(moved).replaceAll("<", "\\u003c")});
          const follow = () => {
            const id = location.hash.slice(1);
            const path = moved.get(id);
            if (path && !document.getElementById(id)) location.replace(path + location.search + location.hash);
          };
          window.addEventListener("hashchange", follow);
          follow();
        }</script>`;
      });
    },
    transformContent(context) {
      const byHref = new Map(context.pages.map((page) => [page.href, page]));
      for (const page of context.pages) {
        if (page.meta.hidden) continue;
        const collection = page.collection?.id;
        if (collection === "apps") {
          const [, id = "", kind] = page.slug.split("/");
          if (!kind) {
            page.meta.navIcon = `ti ti-${apps[id] ?? "app-window"}`;
            continue;
          }
          const overview = byHref.get(page.href.slice(0, page.href.lastIndexOf("/")));
          if (!overview || overview.meta.hidden) continue;
          overview.meta.navOverview = "Overview";
          if (kind === "api") {
            page.meta.navTitle = "API";
            page.meta.order = overview.meta.order + 3;
          }
          if (page.kind === "markdown") {
            const moved = movedHeadings.get(overview) ?? [];
            for (const { id } of page.headings) moved.push([id, page.href]);
            movedHeadings.set(overview, moved);
          }
        } else if (collection === "ui") {
          page.meta.navIcon ??= `ti ti-${topics[page.slug] ?? "box"}`;
        } else if (collection === "docs" && guides[page.slug]) {
          page.meta.navOverview = page.meta.navTitle;
          page.meta.navTitle = page.meta.section;
          page.meta.navIcon = `ti ti-${guides[page.slug]}`;
        } else if (collection) {
          page.meta.navIcon ??= collection === "code" ? "ti ti-code" : "ti ti-file-text";
        }
      }
    },
  };
}
