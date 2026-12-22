import type { FibelPage, FibelPlugin, NavSection } from "@k2b/fibel";

// An app's pages live at /<id> and optionally /<id>/guide, /<id>/automation and /<id>/api.
// "/api" alone is the cross-app API search, not an app.
const kinds = [
  ["", "Overview"],
  ["guide", "User guide"],
  ["automation", "Automation"],
  ["api", "API"],
] as const;
const appPage = /^\/([^/]+)(?:\/(guide|automation|api))?$/;

type App = { label: string; overview?: FibelPage; pages: FibelPage[] };

const icons: Record<string, string> = {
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

export type SidebarBranch = {
  href: string;
  label: string;
  children: readonly { label: string; href: string; related?: readonly string[] }[];
};

/** Leave selected sections folded until visited. Only the current topic lists its children. */
export function appNavigationPlugin(
  options: { foldInactive?: Record<string, readonly string[]>; branches?: readonly SidebarBranch[] } = {},
): FibelPlugin {
  const apps = new Map<FibelPage, App>();
  const folded = new Set<string>();
  const sidebars = new Map<string, NavSection[]>();
  const branches = new Map<string, SidebarBranch>();
  for (const branch of options.branches ?? []) {
    branches.set(branch.href, branch);
    for (const child of branch.children) {
      folded.add(child.href);
      branches.set(child.href, branch);
      for (const href of child.related ?? []) {
        folded.add(href);
        branches.set(href, branch);
      }
    }
  }

  return {
    name: "app-navigation",
    setup(context) {
      // A shared link to a heading can predate the split into guide and automation.
      // Fragments never reach the server, so follow a moved heading in the browser.
      context.bodyItems.push((page) => {
        const app = apps.get(page);
        if (app?.overview !== page) return "";
        const moved = app.pages
          .filter((child) => child !== page && child.kind === "markdown")
          .flatMap((child) => child.headings.map(({ id }) => [id, child.href]));
        if (!moved.length) return "";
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
      const render = context.services.renderPage;
      context.services.renderPage = async (page, request, fibel) => {
        const html = await render(page, request, fibel);
        const collection = page.collection?.id ?? "";
        const sections = sidebars.get(`${page.locale.code}:${collection}`);
        const rewriter = navigation(
          page,
          apps.get(page),
          sections ?? [],
          folded,
          options.foldInactive?.[collection],
          branches.get(page.href),
        );
        // Markdown returns a string. Solid SSR returns an HTML response with its own headers.
        if (typeof html === "string") return rewriter.transform(html);
        return html.headers.get("content-type")?.startsWith("text/html") ? rewriter.transform(html) : html;
      };
    },
    afterContent(context) {
      const groups = new Map<string, Map<string, FibelPage>>();
      for (const page of context.pages) {
        const match = page.collection?.id === "apps" && !page.meta.hidden ? appPage.exec(page.slug) : null;
        if (!match || (match[1] === "api" && !match[2])) continue;
        const key = `${page.locale.code}:${match[1]}`;
        groups.set(key, (groups.get(key) ?? new Map()).set(match[2] ?? "", page));
      }
      for (const group of groups.values()) {
        const overview = group.get("");
        const pages = kinds.flatMap(([kind]) => group.get(kind) ?? []);
        if (pages.length < 2) continue;
        const api = group.get("api");
        if (overview && api) api.meta.order = overview.meta.order + 3;
        const app = { label: overview?.meta.navTitle ?? pages[0].meta.navTitle, overview, pages };
        for (const page of pages) apps.set(page, app);
        if (overview) for (const page of pages) if (page !== overview) folded.add(page.href);
      }
      for (const sections of context.nav.values()) {
        const page = sections[0]?.pages[0];
        if (page?.collection) sidebars.set(`${page.locale.code}:${page.collection.id}`, sections);
      }
    },
  };
}

function navigation(
  page: FibelPage,
  app: App | undefined,
  sections: NavSection[],
  folded: Set<string>,
  foldInactive?: readonly string[],
  branch?: SidebarBranch,
) {
  let section = -1;
  return new HTMLRewriter()
    .on(".fibel-prose pre, .fibel-prose .fibel-table-scroll", {
      element(block) {
        block.setAttribute("tabindex", "0");
      },
    })
    .on("main > article > div:first-child > h1, .fibel-prose h1, .fibel-prose h5, .fibel-prose h6", {
      element(heading) {
        const id = heading.getAttribute("id") || "page-title";
        heading.setAttribute("id", id);
        heading.setAttribute("class", `${heading.getAttribute("class") ?? ""} heading-anchor`);
        heading.append(
          `<button class="heading-copy" type="button" data-copy-heading="${escape(id)}" aria-label="Copy link to ${escape(id === "page-title" ? page.meta.title : id)}"><svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M10 14l4-4M7 10l-2 2a5 5 0 0 0 7 7l2-2M17 14l2-2a5 5 0 0 0-7-7l-2 2"/></svg></button>`,
          { html: true },
        );
      },
    })
    .on("[data-sidebar] details", {
      element(details) {
        const group = sections[++section];
        if (group?.pages.length && group.pages.every((entry) => folded.has(entry.href))) details.remove();
        // Fibel's reader already opens just the current section.
        else if (!group || !foldInactive?.includes(group.label)) details.setAttribute("open", "");
      },
    })
    .on("[data-sidebar] a.fibel-sidebar-link", {
      element(link) {
        const href = link.getAttribute("href") ?? "";
        if (folded.has(href)) {
          link.remove();
          return;
        }
        if (branch && href === branch.href) {
          link.before('<div class="ui-topic-links">', { html: true });
          link.after(`${renderBranch(branch, page.href)}</div>`, { html: true });
        }
        if (page.collection?.id !== "apps") return;
        const key = href.split("/")[3] ?? "";
        const icon = Object.hasOwn(icons, key) ? icons[key] : "app-window";
        link.prepend(`<i class="ti ti-${icon}" aria-hidden="true"></i>`, { html: true });
        if (app && href === (app.overview ?? app.pages[0]).href) {
          if (page !== app.overview) link.setAttribute("class", `${link.getAttribute("class") ?? ""} is-active`);
          link.removeAttribute("aria-current");
          link.setAttribute("data-app-parent", "");
          link.after(renderNavigation(app, page), { html: true });
        }
      },
    });
}

function renderBranch(branch: SidebarBranch, current: string) {
  const links = branch.children.map(({ label, href, related }) => {
    const active = href === current ? ' aria-current="page"' : related?.includes(current) ? ' aria-current="location"' : "";
    return `<a href="${escape(href)}"${active}>${escape(label)}</a>`;
  });
  const label = escape(branch.label);
  return `<details open><summary aria-label="Toggle ${label} pages"><i class="ti ti-chevron-right" aria-hidden="true"></i></summary><nav class="ui-subnav" aria-label="${label}">${links.join("")}</nav></details>`;
}

function renderNavigation(app: App, current: FibelPage) {
  const links = app.pages.map((page) => {
    const kind = appPage.exec(page.slug)?.[2] ?? "";
    const label = kinds.find(([candidate]) => candidate === kind)?.[1] ?? page.meta.navTitle;
    const currentPage = page === current ? ' aria-current="page"' : "";
    return `<li><a href="${escape(page.href)}"${currentPage}>${label}</a></li>`;
  });
  return `<nav class="app-nav" aria-label="${escape(app.label)}"><ul>${links.join("")}</ul></nav>`;
}

const escape = (value: string) => value.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
